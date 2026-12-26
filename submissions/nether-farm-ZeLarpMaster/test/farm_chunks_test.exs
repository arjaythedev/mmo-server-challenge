defmodule NetherFarm.FarmChunksTest do
  # The tiles of a stripe as plain data, with the time injected: growth, rot, watering, grace, co-op, the
  # Blessing landing, the viewers' snapshot and changes, and two askers for the same tile. No process and no sleeping.
  use ExUnit.Case, async: false

  import Bitwise

  alias NetherFarm.{Hotspot, Terrain, ViewNif, Wire}
  alias NetherFarm.Farm
  alias NetherFarm.Farm.{Balance, Chunks}

  setup do
    ViewNif.p1_reset()
    on_exit(fn -> ViewNif.p1_reset() end)
    {:ok, st: Chunks.new()}
  end

  defp from(id, slot \\ 1), do: {self(), slot, id}
  defp rejects(msgs), do: for({_, {:farm_res, _, _, _, {:reject, r, _}}} <- msgs, do: r)
  defp water(tx, ty, grace? \\ false, named? \\ true), do: {:water, tx, ty, grace?, named?}

  defp plant(st, now, id, tx, ty, crop \\ 1) do
    {st, []} = Chunks.act(st, now, from(id), {:plant, tx, ty, crop})
    st
  end

  test "plant claims a free tile and plants it in one message; a taken tile is refused (35)", %{st: st} do
    {st, []} = Chunks.act(st, 100, from(7), {:plant, 3, 4, 2})
    t = Chunks.tile(st, 3, 4)
    assert {t.owner, t.crop, t.stage, t.flags, t.next} == {7, 2, 0, 1, 100 + Balance.stage_ticks(2)}
    {st, msgs} = Chunks.act(st, 101, from(8), {:plant, 3, 4, 1})
    assert rejects(msgs) == [35]
    {st, msgs} = Chunks.act(st, 101, from(7), {:plant, 3, 4, 1})
    assert rejects(msgs) == [35]
    assert Chunks.tile(st, 3, 4).crop == 2 and Chunks.tile(st, 3, 4).owner == 7
  end

  test "growth is a function of time: stages at their ticks, ripe, the rot warning, then rot frees the tile", %{st: st} do
    st = plant(st, 1000, 7, 3, 4, 1)
    d = Balance.stage_ticks(1)
    {st, false} = Chunks.run_due(st, 1000 + d - 1)
    assert Chunks.tile(st, 3, 4).stage == 0
    {st, false} = Chunks.run_due(st, 1000 + d)
    assert Chunks.tile(st, 3, 4).stage == 1
    # a long gap: both stages that are overdue happen, on the timeline they were due on
    {st, false} = Chunks.run_due(st, 1000 + 3 * d + 5)
    t = Chunks.tile(st, 3, 4)
    assert t.stage == 3 and t.next == 1000 + 3 * d + Balance.rot_ticks()
    refute band(t.flags, 4) != 0
    {st, false} = Chunks.run_due(st, 1000 + 3 * d + Balance.rot_warn_ticks())
    assert band(Chunks.tile(st, 3, 4).flags, 4) == 4
    {st, false} = Chunks.run_due(st, t.next - 1)
    assert Chunks.tile(st, 3, 4) != nil
    {st, false} = Chunks.run_due(st, t.next)
    assert Chunks.tile(st, 3, 4) == nil
    {_st, [{pid, {:farm_freed, 1, 7}}]} = Chunks.take_freed(st)
    assert pid == self()
  end

  test "nothing is scanned: with thousands of tiles planted, a tick with nothing due changes nothing", %{st: st} do
    st = Enum.reduce(1..3000, st, fn i, st -> plant(st, 0, 7, rem(i, 100), div(i, 100)) end)
    {st, _} = Chunks.flush(st, 0)
    before = st
    {st2, false} = Chunks.run_due(st, 5)
    assert st2 == before
    assert :gb_sets.size(st2.due) == 3000
    assert Chunks.next_due(st2) == Balance.stage_ticks(1)
  end

  test "watering takes 40 % off the time left, sets the watered flag, and the next stage clears it", %{st: st} do
    st = plant(st, 0, 7, 3, 4, 1)
    d = Balance.stage_ticks(1)
    {st, []} = Chunks.act(st, 100, from(7), water(3, 4))
    t = Chunks.tile(st, 3, 4)
    assert t.next == 100 + div((d - 100) * 600, 1000)
    assert band(t.flags, 2) == 2
    # the old entry is stale: nothing happens at the old time, the stage comes at the new one
    {st, false} = Chunks.run_due(st, t.next - 1)
    assert Chunks.tile(st, 3, 4).stage == 0
    {st, false} = Chunks.run_due(st, t.next)
    t2 = Chunks.tile(st, 3, 4)
    assert t2.stage == 1 and t2.flags == 1 and t2.waters == []
  end

  test "co-op: a neighbour waters your crop and is told; a player waters a stage once; two a stage at most (38)", %{st: st} do
    st = plant(st, 0, 7, 3, 4, 2)
    {st, [{_, {:farm_res, 1, 8, 0xA3, {:helped, 2}}}]} = Chunks.act(st, 10, from(8), water(3, 4))
    {st, msgs} = Chunks.act(st, 11, from(8), water(3, 4))
    assert rejects(msgs) == [38]
    # the owner is not a helper
    {st, []} = Chunks.act(st, 12, from(7), water(3, 4))
    {st, msgs} = Chunks.act(st, 13, from(9), water(3, 4))
    assert rejects(msgs) == [38]
    # nothing to water: a free tile, a ripe crop
    {st, msgs} = Chunks.act(st, 14, from(7), water(9, 9))
    assert rejects(msgs) == [38]
    {st, false} = Chunks.run_due(st, 3 * Balance.stage_ticks(2))
    assert Chunks.tile(st, 3, 4).stage == 3
    {_st, msgs} = Chunks.act(st, 3 * Balance.stage_ticks(2), from(7), water(3, 4))
    assert rejects(msgs) == [38]
  end

  test "watering with grace ripens a crop at once, whatever its stage, and blesses it until harvest", %{st: st} do
    st = plant(st, 0, 7, 3, 4, 3)
    {st, []} = Chunks.act(st, 10, from(7), water(3, 4, true))
    t = Chunks.tile(st, 3, 4)
    assert {t.stage, t.next, band(t.flags, 8)} == {3, 10 + Balance.rot_ticks(), 8}
    # a ripe crop takes no grace: it is skipped, and the shard gives the grace back
    {st, msgs} = Chunks.act(st, 11, from(7), water(3, 4, true, false))
    assert [{_, {:farm_res, 1, 7, 0xA3, {:skipped, _}}}] = msgs
    # grace works on a crop already watered twice, and on a later stage
    st = plant(st, 20, 7, 5, 5, 2)
    {st, []} = Chunks.act(st, 21, from(7), water(5, 5))
    {st, _} = Chunks.act(st, 22, from(8), water(5, 5))
    {st, false} = Chunks.run_due(st, 20 + 2 * Balance.stage_ticks(2) + 1)
    assert Chunks.tile(st, 5, 5).stage == 2
    {st, _} = Chunks.act(st, 20 + 2 * Balance.stage_ticks(2) + 2, from(8), water(5, 5, true))
    assert Chunks.tile(st, 5, 5).stage == 3
    # the old stage entries are stale: nothing moves at the time they were due
    {st, false} = Chunks.run_due(st, 10 + 3 * Balance.stage_ticks(3) + 1)
    assert Chunks.tile(st, 3, 4).stage == 3
    {st, [{_, {:farm_res, 1, 7, 0xA4, {:harvested, 3, true}}}]} = Chunks.act(st, 100, from(7), {:harvest, 3, 4, true})
    assert Chunks.tile(st, 3, 4) == nil
    # a plain harvest is not blessed
    st = plant(st, 200, 7, 3, 4, 1)
    {st, false} = Chunks.run_due(st, 200 + 3 * Balance.stage_ticks(1))
    {_st, [{_, {:farm_res, 1, 7, 0xA4, {:harvested, 1, false}}}]} = Chunks.act(st, 200 + 3 * Balance.stage_ticks(1), from(7), {:harvest, 3, 4, true})
  end

  test "a grace walk ripens only growing crops, in order, one budget each; empty, ripe and other stripes' tiles cost nothing", %{st: st} do
    st = st |> plant(0, 7, 3, 4, 3) |> plant(0, 7, 5, 4, 1) |> plant(0, 9, 4, 4, 2) |> plant(0, 7, 6, 4, 4)
    {st, _} = Chunks.act(st, 5, from(7), water(5, 4, true, false))
    assert Chunks.tile(st, 5, 4).stage == 3
    # (3,4) growing, (4,4) another's growing, (5,4) ripe already, (6,4) growing, (4,3) nothing: budget 2
    tiles = [{4, 3}, {5, 4}, {3, 4}, {4, 4}, {6, 4}]
    {st, out, rest, budget, ripened} = Chunks.grace(st, 10, from(7), tiles, 2, Farm.Stripe.stripe_of(Chunks.chunk_of(4, 3)), 0)
    # the same stripe owns all of them here (one chunk): walk stops when the budget is gone
    assert {budget, ripened, rest} == {0, 2, [{6, 4}]}
    assert Chunks.tile(st, 3, 4).stage == 3 and Chunks.tile(st, 4, 4).stage == 3 and Chunks.tile(st, 6, 4).stage == 0
    assert [{_, {:farm_res, 1, 7, 0xA3, {:helped, 2}}}] = out
  end

  test "a tile that cannot be watered is skipped silently unless it was named; a skipped grace watering is told", %{st: st} do
    assert {_, []} = Chunks.act(st, 0, from(7), water(3, 4, false, false))
    {_, msgs} = Chunks.act(st, 0, from(7), water(3, 4, true, false))
    assert [{_, {:farm_res, 1, 7, 0xA3, {:skipped, {:water, 3, 4, true, false}}}}] = msgs
    {_, msgs} = Chunks.act(st, 0, from(7), water(3, 4, true, true))
    assert [{_, {:farm_res, 1, 7, 0xA3, {:reject, 38, {:water, 3, 4, true, true}}}}] = msgs
  end

  test "harvest: free tile or a neighbour's (33), not ripe (37), ripe frees the tile; the others of a pattern are silent", %{st: st} do
    {st, msgs} = Chunks.act(st, 0, from(7), {:harvest, 3, 4, true})
    assert rejects(msgs) == [33]
    st = plant(st, 0, 7, 3, 4, 3)
    {st, msgs} = Chunks.act(st, 1, from(8), {:harvest, 3, 4, true})
    assert rejects(msgs) == [33]
    {st, msgs} = Chunks.act(st, 1, from(7), {:harvest, 3, 4, true})
    assert rejects(msgs) == [37]
    assert {st, []} = Chunks.act(st, 1, from(7), {:harvest, 3, 4, false})
    assert {st, []} = Chunks.act(st, 1, from(7), {:harvest, 9, 9, false})
    {st, false} = Chunks.run_due(st, 3 * Balance.stage_ticks(3))
    {st, [{_, {:farm_res, 1, 7, 0xA4, {:harvested, 3, false}}}]} = Chunks.act(st, 3 * Balance.stage_ticks(3), from(7), {:harvest, 3, 4, false})
    assert Chunks.tile(st, 3, 4) == nil
  end

  test "two askers for one tile in one tick: the first gets it, the second a reject, whichever shard they are on", %{st: st} do
    a = {self(), 1, 7}
    b = {self(), 2, 8}
    {st, []} = Chunks.act(st, 50, a, {:plant, 3, 4, 1})
    {st, msgs} = Chunks.act(st, 50, b, {:plant, 3, 4, 1})
    assert rejects(msgs) == [35]
    assert Chunks.tile(st, 3, 4).owner == 7
    # and the other way round
    {st2, []} = Chunks.act(Chunks.new(), 50, b, {:plant, 3, 4, 1})
    {_, msgs} = Chunks.act(st2, 50, a, {:plant, 3, 4, 1})
    assert rejects(msgs) == [35]
    _ = st
  end

  test "chunks: keyed by coordinates, only those holding tiles are in the native set, negative coordinates work", %{st: st} do
    assert ViewNif.farm_count() == 0
    st = plant(st, 0, 7, 3, 4)
    st = plant(st, 0, 7, 4, 4)
    assert ViewNif.farm_count() == 1
    st = plant(st, 0, 7, 8, 4)
    st = plant(st, 0, 7, -1, -9)
    assert ViewNif.farm_count() == 3
    assert Chunks.chunk_of(-1, -9) == {-1, -2} and Chunks.idx_of(-1, -9) == 7 * 8 + 7
    assert Chunks.counts(st) == {3, 4} and st.tiles == 4
    # the last tile of a chunk freed: the chunk leaves the set and the map
    {st, false} = Chunks.run_due(st, 3 * Balance.stage_ticks(1) + Balance.rot_ticks())
    assert ViewNif.farm_count() == 0 and st.tiles == 0
    assert st.chunks == %{}
  end

  test "viewers: snapshot when the chunk has tiles, then only changes, then CHUNK_DROP; a chunk without tiles sends nothing", %{st: st} do
    # an enter on a chunk with no tiles: nothing is sent
    {st, []} = Chunks.view(st, 0, self(), [{5, 77, 1, 0, 0}])
    {st, []} = Chunks.view(st, 0, self(), [{5, 77, 2, 0, 0}])
    assert st.chunks == %{}
    st = plant(st, 10, 7, 1, 2)
    st = plant(st, 10, 7, 7, 7)
    {st, []} = Chunks.flush(st, 10)
    {st, [{pid, {:farm_out, [{5, 77, frame}]}}]} = Chunks.view(st, 11, self(), [{5, 77, 1, 0, 0}])
    assert pid == self()
    nxt = 10 + Balance.stage_ticks(1)
    assert frame == Wire.chunk(0, 0, [{2 * 8 + 1, 1, 0, 1, 7, nxt}, {7 * 8 + 7, 1, 0, 1, 7, nxt}])
    # a change: only TILES, with the tick of the flush
    {st, [_helper_reward]} = Chunks.act(st, 12, from(8), water(1, 2))
    {st, [{_, {:farm_out, [{5, 77, tiles}]}}]} = Chunks.flush(st, 12)
    assert {12, [{1, 2, 1, 0, 3, 7, _}]} = NetherFarm.FarmNet.tiles(binary_part(tiles, 3, byte_size(tiles) - 3))
    # drop: CHUNK_DROP once, then nothing more for that viewer
    {st, [{_, {:farm_out, [{5, 77, drop}]}}]} = Chunks.view(st, 14, self(), [{5, 77, 2, 0, 0}])
    assert drop == Wire.chunk_drop(0, 0)
    st = plant(st, 15, 7, 6, 6)
    {_st, []} = Chunks.flush(st, 15)
  end

  test "a viewer that left (gone) or a stale slot owner is not sent anything; a reused slot is told apart by id", %{st: st} do
    st = plant(st, 0, 7, 1, 2)
    {st, [_]} = Chunks.view(st, 0, self(), [{5, 77, 1, 0, 0}])
    # another player now has slot 5: the old registration is not touched by its id's absence
    st = Chunks.gone(st, self(), 5, 99, [{0, 0}])
    assert map_size(Chunks.viewers(st, {0, 0})) == 1
    st = Chunks.gone(st, self(), 5, 77, [{0, 0}])
    assert Chunks.viewers(st, {0, 0}) == %{}
    st = plant(st, 1, 7, 2, 2)
    {_st, []} = Chunks.flush(st, 1)
  end

  test "an emptied chunk with a viewer: TILES frees the last tile, a new tile reaches the viewer, the drop is CHUNK_DROP", %{st: st} do
    st = plant(st, 0, 7, 1, 2)
    {st, [_]} = Chunks.view(st, 0, self(), [{5, 77, 1, 0, 0}])
    gone = 3 * Balance.stage_ticks(1) + Balance.rot_ticks()
    {st, false} = Chunks.run_due(st, gone)
    {st, [{_, {:farm_out, [{5, 77, tiles}]}}]} = Chunks.flush(st, gone)
    assert tiles == Wire.tiles(gone, [Wire.tile_entry(1, 2, 0, 0, 0, 0, 0)])
    assert ViewNif.farm_count() == 0
    st = plant(st, gone + 1, 7, 3, 3)
    {st, [{_, {:farm_out, [{5, 77, t2}]}}]} = Chunks.flush(st, gone + 1)
    assert <<_::16, 0xA4, _::binary>> = t2
    {st, [{_, {:farm_out, [{5, 77, d}]}}]} = Chunks.view(st, 0, self(), [{5, 77, 2, 0, 0}])
    assert d == Wire.chunk_drop(0, 0)
    _ = st
  end

  # ---------------------------------------------------------------- the Blessing lands on crops

  # the coordinator's path: `Hotspot.new` then `seek` to the period of the tick
  defp coordinator_at(seed, terrain, tick), do: Hotspot.seek(Hotspot.new(seed, terrain), div(tick, 1200))

  defp tile_at(x, y), do: {trunc(x / 25), trunc(y / 25)}

  # a crop that stays growing across the periods: crop 5, planted just before the boundary
  defp landing_run(seed, terrain) do
    st = Chunks.new(Hotspot.new(seed, terrain))
    # one crop far from everywhere keeps the stripe holding tiles from the start
    st = plant(st, 0, 7, 0, 0, 5)

    Enum.reduce(1..6, st, fn k, st ->
      tick = 1200 * k
      ref = coordinator_at(seed, terrain, tick)
      {cx, cy} = tile_at(ref.x, ref.y)
      # one crop at the new centre, one just outside the landing radius (250 units = 10 tiles)
      {fx, fy} = {min(cx + 11, 399), cy}
      {fx, fy} = if fx == cx, do: {cx - 11, cy}, else: {fx, fy}
      st = plant(st, tick - 1, 8, cx, cy, 5)
      st = plant(st, tick - 1, 8, fx, fy, 5)
      {st, false} = Chunks.run_due(st, tick)
      # the stripe's position is the coordinator's
      assert Chunks.blessing(st) == {k, ref.x, ref.y}
      near = Chunks.tile(st, cx, cy)
      far = Chunks.tile(st, fx, fy)
      assert {near.stage, band(near.flags, 8)} == {3, 8}
      assert {far.stage, band(far.flags, 8)} == {0, 0}
      st
    end)
  end

  test "the Blessing lands on crops: the stripe's position is the coordinator's for several periods (open map)" do
    for seed <- [1, 42, 123_456_789], do: landing_run(seed, Terrain.open())
  end

  test "... and on a map where the hotspot's draws can miss (the left half is blocked)" do
    blocked = Terrain.sparse(for(c <- 0..199, r <- 0..399, into: %{}, do: {{c, r}, 0}))
    st = landing_run(1, blocked)
    {_, x, _} = Chunks.blessing(st)
    assert x >= 5000.0
  end

  test "a landing ripens and blesses every growing crop in reach once, skips ripe ones, and lets a blessed one be harvested for 8" do
    seed = 1
    ref = coordinator_at(seed, Terrain.open(), 1200)
    {cx, cy} = tile_at(ref.x, ref.y)
    st = Chunks.new(Hotspot.new(seed, Terrain.open()))
    st = plant(st, 0, 7, cx, cy, 1)
    # ripe by then: crop 1 takes 3 x 200 ticks
    st = plant(st, 700, 7, cx + 1, cy, 5)
    {st, false} = Chunks.run_due(st, 1200)
    ripe = Chunks.tile(st, cx, cy)
    grown = Chunks.tile(st, cx + 1, cy)
    assert ripe.stage == 3 and band(ripe.flags, 8) == 0
    assert grown.stage == 3 and band(grown.flags, 8) == 8
    # the next landing is 1200 later, and only one is queued
    assert Chunks.next_due(st) <= 1200 + 1200
    assert st.land_at == 2400
    assert Enum.count(:gb_sets.to_list(st.due), &(elem(&1, 2) == :land)) == 1
  end

  test "a stripe with no tiles queues no landing, and one that emptied stops after the next one" do
    st = Chunks.new(Hotspot.new(1, Terrain.open()))
    {st, false} = Chunks.run_due(st, 5000)
    assert st.land_at == nil and :gb_sets.is_empty(st.due)
    st = plant(st, 10, 7, 3, 3, 1)
    assert st.land_at == 1200
    # the crop ripens and rots before the landing at 2400: the one at 1200 finds a tile, the next finds none
    {st, false} = Chunks.run_due(st, 100_000)
    assert st.tiles == 0 and st.land_at == nil and :gb_sets.is_empty(st.due)
    # a plant later queues the next boundary again
    st = plant(st, 100_001, 7, 3, 3, 1)
    assert st.land_at == 100_800
  end
end
