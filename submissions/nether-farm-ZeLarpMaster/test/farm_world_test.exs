defmodule NetherFarm.FarmWorldTest do
  # Stage 1b over UDP, against 16 real shards and the 8 stripes, the ticks run by the test (so growth
  # is injected time, not sleeping): the full loop, two shards on one tile, a viewer walking a chunk in
  # and out, co-op watering, the limits, and that an empty farm costs nothing.
  # every receive mode of the shards (FarmNet.modes/0): the fallback gen_udp active, the shipped drain, the drain with rxc
  use ExUnit.Case, async: false, parameterize: NetherFarm.FarmNet.modes()

  alias NetherFarm.{Farm, FarmNet, ViewNif, Wire}
  alias NetherFarm.Farm.{Balance, Chunks}

  setup %{mode: mode} do
    on_exit(fn -> Balance.set_time_scale(1000) end)
    {:ok, world: FarmNet.start_world(hotspot: {9000.0, 9000.0}, mode: mode)}
  end

  # the centre of tile (tx, ty)
  defp at(tx, ty), do: {(tx + 0.5) * 25, (ty + 0.5) * 25}
  defp find_all(log, op), do: for({o, p} <- log, o == op, do: p)
  defp rejects(log), do: for({0x88, <<op, reason>>} <- log, do: {op, reason})
  defp last_inv(log), do: log |> find_all(0xA1) |> List.last() |> FarmNet.inv()

  defp place(w, shard, name, tx, ty) do
    c = FarmNet.connect(w, shard, name)
    {x, y} = at(tx, ty)
    FarmNet.teleport(c, x, y)
    c
  end

  defp tiles_seen(log), do: for(p <- find_all(log, 0xA4), do: FarmNet.tiles(p))
  defp chunks_seen(log), do: for(p <- find_all(log, 0xA2), do: FarmNet.chunk(p))

  test "the full loop: scythe loot, sell, buy a seed, plant, water, harvest, sell, buy a tool", %{world: w} do
    Balance.set_time_scale(100)
    c = place(w, 0, "loop", 80, 80)

    # the scythe: loot arrives (and is weeds for the rest of the loop, to be sure of what there is)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.use_frame(1))
    c = FarmNet.run(w, c, 3) |> hd()
    assert find_all(c.log, 0xA5) != []
    FarmNet.set_farm(c, fn f -> %{f | items: %{0 => 8}} end)

    # a market sells the weeds
    {mx, my} = hd(Balance.markets())
    FarmNet.teleport(c, mx, my)
    FarmNet.tick(w, 2)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.sell_frame(0))
    c = FarmNet.run(w, c, 2) |> hd()
    assert find_all(c.log, 0xA6) == [<<0, 8::32-little, 0::32, 0::64>>]
    assert last_inv(c.log).coins == 8 and last_inv(c.log).items == %{}

    # a seed of crop 2 (7 coins)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.buy_frame(0, 2, 1))
    c = FarmNet.run(w, c, 2) |> hd()
    assert last_inv(c.log).items == %{18 => 1} and last_inv(c.log).coins == 1

    # the plot: one PLANT digs the hole, claims the tile and plants it
    {x, y} = at(80, 80)
    FarmNet.teleport(c, x, y)
    FarmNet.tick(w, 2)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.plant_frame(80, 80, 2))
    c = FarmNet.run(w, c, 10) |> hd()
    # a PLANT that works sends INV at once: the seed is counted, the plot used, no reject
    assert [plant_inv] = find_all(c.log, 0xA1) |> Enum.map(&FarmNet.inv/1)
    assert plant_inv.used == 1 and plant_inv.items == %{} and rejects(c.log) == []
    assert FarmNet.farm_of(c).plots == 1

    # the chunk reached us: a CHUNK with the tile, then growth stages as TILES
    assert [{10, 10, [{0, 2, 0, 1, id, _next}]}] = Enum.take(chunks_seen(c.log), 1)
    assert id == c.id

    # not ripe yet
    c = FarmNet.act(c, Wire.harvest_frame(80, 80))
    c = FarmNet.run(w, c, 2) |> hd()
    assert {0xA4, 37} in rejects(c.log)

    # water with the can; run until ripe
    c = FarmNet.act(c, Wire.water_frame(80, 80))
    c = FarmNet.run(w, c, Balance.stage_ticks(2) * 3) |> hd()
    stages = for {_t, es} <- tiles_seen(c.log), {80, 80, 2, st, _, _, _} <- es, do: st
    assert Enum.uniq(stages) |> Enum.filter(&(&1 > 0)) == [1, 2, 3]

    # harvest: LOOT with useSeq 0 (5 of crop 2, no seed back, 3 points), INV, the plot given back
    c = FarmNet.clear(c) |> FarmNet.act(Wire.harvest_frame(80, 80))
    c = FarmNet.run(w, c, 3) |> hd()
    assert [{0, [{2, 5}], 3, 0}] = Enum.map(find_all(c.log, 0xA5), &FarmNet.loot/1)
    inv = last_inv(c.log)
    assert inv.used == 0 and inv.items == %{2 => 5} and inv.points == 3
    # the tile is free again for everyone to see
    {_, es} = c.log |> tiles_seen() |> List.last()
    assert {80, 80, 0, 0, 0, 0, 0} in es

    # the market pays 8 a produce of crop 2 (crop 1 is the one wanted now), and the scythe costs more than that
    FarmNet.teleport(c, mx, my)
    FarmNet.tick(w, 2)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.sell_frame(0))
    c = FarmNet.act(c, Wire.buy_frame(1, 0, 1))
    c = FarmNet.run(w, c, 3) |> hd()
    assert find_all(c.log, 0xA6) == [<<0, 40::32-little, 0::32, 0::64>>]
    assert {0xA6, 41} in rejects(c.log)
    assert FarmNet.farm_of(c).coins == 41
  end

  test "two shards ask for one tile in one tick: one gets it, the other a REJECT 35 and its seed and plot back", %{world: w} do
    a = place(w, 0, "left", 80, 80)
    b = place(w, 5, "right", 81, 80)
    a = FarmNet.clear(a) |> FarmNet.act(Wire.plant_frame(80, 80, 1))
    b = FarmNet.clear(b) |> FarmNet.act(Wire.plant_frame(80, 80, 1))
    [a, b] = FarmNet.run(w, [a, b], 6)
    owner = Chunks.tile(:sys.get_state(Farm.Stripe.name(Farm.Stripe.stripe_of({10, 10}))).chunks, 80, 80).owner
    assert owner in [a.id, b.id]
    all = rejects(a.log) ++ rejects(b.log)
    assert all == [{0xA2, 35}]
    {winner, loser} = if owner == a.id, do: {a, b}, else: {b, a}
    assert FarmNet.farm_of(winner).plots == 1
    assert FarmNet.farm_of(loser).plots == 0
    assert rejects(loser.log) == [{0xA2, 35}] and last_inv(loser.log).used == 0 and FarmNet.farm_of(loser).items == %{17 => 6}
    # both were told of the plot at once (INV used 1); the loser then gets the refund INV (used 0), after its REJECT
    assert (find_all(winner.log, 0xA1) |> Enum.map(&FarmNet.inv/1) |> Enum.map(& &1.used)) == [1]
    assert (find_all(loser.log, 0xA1) |> Enum.map(&FarmNet.inv/1) |> Enum.map(& &1.used)) == [1, 0]
    ops = for {op, _} <- loser.log, op in [0xA1, 0x88], do: op
    assert ops == [0xA1, 0x88, 0xA1]
  end

  test "a viewer walking a chunk in and out: snapshot once, changes while held, CHUNK_DROP past the hysteresis", %{world: w} do
    a = place(w, 0, "farmer", 80, 80)
    h = place(w, 7, "helper", 81, 80)
    a = FarmNet.act(a, Wire.plant_frame(80, 80, 1))
    # the viewer, 160 units from the chunk (x 2000..2200): outside the 155 of entering
    v = FarmNet.connect(w, 3, "walker")
    FarmNet.teleport(v, 2360, 2100)
    [a, h, v] = FarmNet.run(w, [a, h, v], 12)
    assert chunks_seen(v.log) == []
    # it walks 10 units west (5 a tick): 150 away, it enters, and gets the chunk with its tile
    {v, [a, h]} = walk(w, v, [a, h], -1.0, 2)
    [a, h, v] = FarmNet.run(w, [a, h, v], 12)
    assert [{10, 10, [{0, 1, 0, 1, id, _}]}] = chunks_seen(v.log)
    assert id == a.id
    # a change reaches it, as TILES
    a = FarmNet.act(a, Wire.water_frame(80, 80))
    [a, h, v] = FarmNet.run(w, [a, h, v], 8)
    assert [{_, [{80, 80, 1, 0, 3, _, _}]}] = tiles_seen(v.log)
    # 165 away (it left the 155 but not the 170): still held
    {v, [a, h]} = walk(w, v, [a, h], 1.0, 3)
    [a, h, v] = FarmNet.run(w, [a, h, v], 12)
    assert find_all(v.log, 0xA3) == []
    # 175: dropped, and the changes after it do not reach it
    {v, [a, h]} = walk(w, v, [a, h], 1.0, 2)
    [a, h, v] = FarmNet.run(w, [a, h, v], 12)
    assert find_all(v.log, 0xA3) == [<<10::32-little, 10::32-little>>]
    n = length(tiles_seen(v.log))
    FarmNet.set_farm(h, fn f -> %{f | grace: 10} end)
    h = FarmNet.act(h, Wire.water_frame(80, 80, true))
    [a, h, v] = FarmNet.run(w, [a, h, v], 8)
    assert length(tiles_seen(v.log)) == n
    # back in: a new snapshot, with the crop the grace ripened (stage 3, flags dug + blessed)
    {v, [a, h]} = walk(w, v, [a, h], -1.0, 5)
    [_a, _h, v] = FarmNet.run(w, [a, h, v], 12)
    assert [_, {10, 10, [{0, 1, 3, 9, _, _}]}] = chunks_seen(v.log)
  end

  test "a grace watering with a 3 by 3 can ripens the growing crops of the pattern in order, across chunks, and the empty tiles cost nothing", %{world: w} do
    c = place(w, 0, "grace", 8, 80)
    FarmNet.set_farm(c, fn f -> %{f | items: %{17 => 6}} end)
    growing = [{7, 79}, {7, 81}, {9, 81}]
    c = Enum.reduce(growing, FarmNet.clear(c), fn {tx, ty}, c -> FarmNet.act(c, Wire.plant_frame(tx, ty, 1)) end)
    c = hd(FarmNet.run(w, c, 4))
    stage = fn tx, ty -> :sys.get_state(Farm.Stripe.name(Farm.Stripe.stripe_of(Chunks.chunk_of(tx, ty)))).chunks |> Chunks.tile(tx, ty) |> Map.fetch!(:stage) end
    assert Enum.map(growing, fn {x, y} -> stage.(x, y) end) == [0, 0, 0]
    # 3 by 3, grace for 2 tiles, the named tile (8, 80) holds nothing
    FarmNet.set_farm(c, fn f -> %{f | can: 2, grace: 10} end)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.water_frame(8, 80, true))
    c = hd(FarmNet.run(w, c, 4))
    assert Enum.map(growing, fn {x, y} -> stage.(x, y) end) == [3, 3, 0]
    assert rejects(c.log) == []
    assert last_inv(c.log).grace == 0
    # a pattern with nothing growing: rejected (38) and the grace given back
    FarmNet.set_farm(c, fn f -> %{f | grace: 10} end)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.water_frame(20, 80, true))
    c = hd(FarmNet.run(w, c, 4))
    assert {0xA3, 38} in rejects(c.log) or {0xA3, 32} in rejects(c.log)
  end

  # walk `steps` ticks in direction dx (5 units a tick), then stop; the others keep their sessions alive
  defp walk(w, v, others, dx, steps) do
    v = FarmNet.act(v, Wire.move_frame(1, dx, 0.0))
    [v | others] = FarmNet.run(w, [v | others], steps)
    v = FarmNet.act(v, Wire.move_frame(2, 0.0, 0.0))
    FarmNet.tick(w, 1)
    {FarmNet.drain(v), others}
  end

  test "co-op: a neighbour on another shard waters your crop and is paid, and everyone in view sees it", %{world: w} do
    a = place(w, 0, "owner", 80, 80)
    b = place(w, 7, "helper", 81, 80)
    a = FarmNet.act(a, Wire.plant_frame(80, 80, 1))
    [a, b] = FarmNet.run(w, [a, b], 6)
    b = FarmNet.clear(b) |> FarmNet.act(Wire.water_frame(80, 80))
    # the helper can neither harvest nor plant on it
    b = FarmNet.act(b, Wire.harvest_frame(80, 80))
    b = FarmNet.act(b, Wire.plant_frame(80, 80, 1))
    [a, b] = FarmNet.run(w, [a, b], 12)
    assert {0xA4, 33} in rejects(b.log)
    assert {0xA2, 35} in rejects(b.log)
    # a seed of that crop and 3 points for the help; the refused plant gave its seed back
    assert FarmNet.farm_of(b).items == %{17 => 7} and FarmNet.farm_of(b).points == 3 and FarmNet.farm_of(b).plots == 0
    assert [{0, [{17, 1}], 3, 0}] = Enum.map(find_all(b.log, 0xA5), &FarmNet.loot/1)
    {_, es} = tiles_seen(a.log) |> List.last()
    assert [{80, 80, 1, 0, flags, owner, _}] = es
    assert Bitwise.band(flags, 2) == 2 and owner == a.id
  end

  test "reach: 85 units for a tile (32), 80 for a market or the church (40); the limit of 10 a second (43)", %{world: w} do
    c = place(w, 0, "far", 80, 80)
    # tile (84, 80) is 4 tiles = 100 units away
    c = FarmNet.clear(c) |> FarmNet.act(Wire.plant_frame(84, 80, 1)) |> FarmNet.act(Wire.sell_frame(0)) |> FarmNet.act(Wire.sell_frame(1))
    c = FarmNet.run(w, c, 2) |> hd()
    assert rejects(c.log) == [{0xA2, 32}, {0xA5, 40}, {0xA5, 40}]
    # 11 plants in one tick (the bucket holds 10, full after a second); each is a different tile in reach
    FarmNet.set_farm(c, fn f -> %{f | items: %{17 => 20}} end)
    c = FarmNet.run(w, c, 20) |> hd() |> FarmNet.clear()
    c = Enum.reduce(0..10, c, fn i, c -> FarmNet.say(c, Wire.plant_frame(79 + rem(i, 3), 79 + div(i, 3), 1)) end)
    FarmNet.delivered(c)
    c = FarmNet.run(w, c, 3) |> hd()
    assert Enum.count(rejects(c.log), &(&1 == {0xA2, 43})) == 1
    # the plot cap (6 at rank 0): the rest of those that were accepted
    assert Enum.count(rejects(c.log), &(&1 == {0xA2, 39})) == 4
    assert FarmNet.farm_of(c).plots == 6
  end

  test "rot frees the tile and the owner's plot", %{world: w} do
    Balance.set_time_scale(10)
    a = place(w, 0, "rotter", 80, 80)
    a = FarmNet.act(a, Wire.plant_frame(80, 80, 1))
    a = FarmNet.run(w, a, 6) |> hd()
    assert FarmNet.farm_of(a).plots == 1
    # ripe, warned (bit 2), then rotten: the plot is back
    a = FarmNet.run(w, a, 3 * Balance.stage_ticks(1) + Balance.rot_ticks() + 10) |> hd()
    assert FarmNet.farm_of(a).plots == 0 and last_inv(a.log).used == 0
    flags = for {_, es} <- tiles_seen(a.log), {80, 80, 1, 3, f, _, _} <- es, do: f
    assert Enum.any?(flags, &(Bitwise.band(&1, 4) == 4))
    assert {80, 80, 0, 0, 0, 0, 0} in (tiles_seen(a.log) |> List.last() |> elem(1))
    assert Chunks.counts(:sys.get_state(Farm.Stripe.name(Farm.Stripe.stripe_of({10, 10}))).chunks) == {0, 0}
    assert ViewNif.farm_count() == 0
  end

  test "an empty farm costs nothing: no stripe message, no work, however many players", %{world: w} do
    cs = for i <- 0..5, do: FarmNet.connect(w, i, "p#{i}")
    before = for i <- 0..7, do: elem(Process.info(Process.whereis(Farm.Stripe.name(i)), :reductions), 1)
    FarmNet.tick(w, 60, false)
    cs = Enum.map(cs, &FarmNet.drain/1)
    assert before == for(i <- 0..7, do: elem(Process.info(Process.whereis(Farm.Stripe.name(i)), :reductions), 1))
    assert ViewNif.farm_count() == 0
    for i <- 0..15, do: assert(ViewNif.p1_touch(i) == <<>>)
    assert Enum.all?(cs, fn c -> chunks_seen(c.log) == [] end)
  end

  test "a farmer who leaves stops being a viewer", %{world: w} do
    a = place(w, 0, "farmer", 80, 80)
    a = FarmNet.act(a, Wire.plant_frame(80, 80, 1))
    v = FarmNet.connect(w, 3, "viewer")
    FarmNet.teleport(v, 2350, 2100)
    [_a, v] = FarmNet.run(w, [a, v], 10)
    ck = {10, 10}
    stripe = Farm.Stripe.name(Farm.Stripe.stripe_of(ck))
    assert map_size(Chunks.viewers(:sys.get_state(stripe).chunks, ck)) == 2
    :ok = :gen_udp.send(v.sock, {127, 0, 0, 1}, v.port, <<6, v.sid::32-little>>)
    FarmNet.tick(w, 2)
    # the bye reached the shard
    for _ <- 1..100, map_size(Chunks.viewers(:sys.get_state(stripe).chunks, ck)) == 2 do
      Process.sleep(5)
      FarmNet.tick(w, 1)
    end

    assert map_size(Chunks.viewers(:sys.get_state(stripe).chunks, ck)) == 1
  end
end
