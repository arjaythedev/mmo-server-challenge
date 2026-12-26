defmodule NetherFarm.ViewRulesTest do
  use ExUnit.Case, async: false

  alias NetherFarm.{ViewNif, ViewSim}

  # the rules of docs/CORE.md ("What every player sees") over many ticks, checked by ViewSim for
  # every viewer at every tick; ROUNDS scales the number of ticks (and the fuzz)
  @scale String.to_integer(System.get_env("ROUNDS", "1"))

  setup do
    start_supervised!(NetherFarm.Snapshot)
    :ok
  end

  defp rand_dir do
    a = :rand.uniform() * 6.283185307
    {:math.cos(a), :math.sin(a)}
  end

  # the players keep their direction, with a few turns and stops
  defp wander(sim) do
    players =
      Map.new(sim.players, fn {id, p} ->
        r = :rand.uniform()

        cond do
          r < 0.04 ->
            {dx, dy} = rand_dir()
            {id, %{p | dx: dx, dy: dy}}

          r < 0.06 ->
            {id, %{p | dx: 0.0, dy: 0.0}}

          true ->
            {id, p}
        end
      end)

    %{sim | players: players}
  end

  defp populate(sim, n, {x0, y0, w, h}, moving \\ true) do
    Enum.reduce(1..n//1, sim, fn _, s ->
      {dx, dy} = if moving, do: rand_dir(), else: {0.0, 0.0}
      {s, _id} = ViewSim.join(s, x0 + :rand.uniform() * w, y0 + :rand.uniform() * h, dx, dy)
      s
    end)
  end

  defp run_wander(sim, ticks) do
    Enum.reduce(1..ticks, sim, fn _, s -> s |> wander() |> ViewSim.step() end)
  end

  test "a crowd walking about: every rule, every tick, every viewer" do
    :rand.seed(:exsss, {1, 2, 3})
    sim = ViewSim.new() |> populate(260, {0, 0, 520, 520})
    sim = run_wander(sim, 120 * @scale)
    assert map_size(sim.players) == 260
    assert Enum.any?(sim.clients, fn {_, c} -> MapSet.size(c.known) > 5 end)
  end

  describe "a view call whose result is thrown away (a phase 2 chunk that timed out)" do
    # the call advanced the viewer's native set, the session update is discarded: the client got no
    # INFO or LEAVE of it. ViewNif.view_lost/2 tells the NIF, whether the call had finished or not.
    defp lost_some(order, p) do
      fn _vid, _tick -> if :rand.uniform() < p, do: order end
    end

    test "a crowd walking about, a tenth of the calls lost after they ran" do
      :rand.seed(:exsss, {11, 12, 13})
      sim = ViewSim.new() |> populate(200, {0, 0, 420, 420})
      sim = ViewSim.run(sim, 8)

      sim =
        Enum.reduce(1..120, sim, fn _, s ->
          s |> wander() |> ViewSim.step(lost: lost_some(:after, 0.1))
        end)

      assert Enum.any?(sim.clients, fn {_, c} -> MapSet.size(c.known) > 5 end)
    end

    test "the calls that run late (reported lost before they ran)" do
      :rand.seed(:exsss, {14, 15, 16})
      sim = ViewSim.new() |> populate(200, {0, 0, 420, 420})
      sim = ViewSim.run(sim, 8)

      Enum.reduce(1..100, sim, fn _, s ->
        s |> wander() |> ViewSim.step(lost: lost_some(:before, 0.1))
      end)
    end

    test "several in a row for one viewer, and the sparse world where members come and go" do
      :rand.seed(:exsss, {17, 18, 19})
      sim = ViewSim.new() |> populate(120, {2000, 2000, 600, 600})
      sim = ViewSim.run(sim, 8)
      lost = fn vid, tick -> if rem(vid, 3) == 0 and rem(tick, 7) < 3, do: :after end
      Enum.reduce(1..140, sim, fn _, s -> s |> wander() |> ViewSim.step(lost: lost) end)
    end

    test "a new member whose INFO was in the lost call gets its INFO on the next call" do
      :rand.seed(:exsss, {1, 1, 1})
      sim = ViewSim.new()
      {sim, v} = ViewSim.join(sim, 500.0, 500.0)
      {sim, a} = ViewSim.join(sim, 560.0, 500.0)

      # the viewer's first call (a survey, INFO for a) is thrown away; the next one must send it again
      sim = ViewSim.step(sim, lost: fn vid, _ -> if vid == v, do: :after end)
      assert sim.clients[v].known == MapSet.new()
      sim = ViewSim.run(sim, 6)
      assert MapSet.member?(sim.clients[v].known, a)
    end

    test "a lost call that removed a member: its LEAVE is still sent" do
      :rand.seed(:exsss, {2, 2, 2})
      {sim, v} = ViewSim.new() |> ViewSim.join(500.0, 500.0)
      {sim, a} = ViewSim.join(sim, 560.0, 500.0, 1.0, 0.0)

      # a walks away at 5 a tick: beyond 155 in about 20 ticks. Lose every call of v from tick 12 to 40
      sim = ViewSim.run(sim, 12)
      assert MapSet.member?(sim.clients[v].known, a)
      lost = fn vid, tick -> if vid == v and tick >= 112 and tick < 140, do: :after end
      sim = Enum.reduce(1..28, sim, fn _, s -> ViewSim.step(s, lost: lost) end)
      sim = ViewSim.run(sim, 12)
      refute MapSet.member?(sim.clients[v].known, a)
    end

    test "view_lost takes a slot and a tick" do
      assert_raise ArgumentError, fn -> ViewNif.view_lost(70_000, 1) end
      assert_raise ArgumentError, fn -> ViewNif.view_lost(1, -1) end
      assert :ok = ViewNif.view_lost(1, 5)
    end
  end

  test "a sparse world: players come and go through each other's range" do
    :rand.seed(:exsss, {4, 5, 6})
    sim = ViewSim.new() |> populate(120, {2000, 2000, 600, 600})
    run_wander(sim, 150 * @scale)
  end

  test "a dense crowd (the hotspot): everyone is within 50 of everyone, and the sets outgrow their first size" do
    :rand.seed(:exsss, {7, 8, 9})
    sim = ViewSim.new() |> populate(300, {4900, 4900, 90, 90}, false)
    sim = ViewSim.run(sim, 20)
    assert Enum.all?(sim.clients, fn {_, c} -> MapSet.size(c.known) == 299 end)
    run_wander(sim, 40 * @scale)
  end

  test "a crowd that gathers and scatters, passing through 50, 150 and 155" do
    :rand.seed(:exsss, {2, 7, 1})
    # two groups walking at each other, through each other, and away
    sim = ViewSim.new()

    sim =
      Enum.reduce(1..60, sim, fn i, s ->
        {s, _} =
          ViewSim.join(
            s,
            3000.0 + :rand.uniform() * 40,
            3000.0 + :rand.uniform() * 40 + i,
            1.0,
            0.0
          )

        {s, _} =
          ViewSim.join(
            s,
            3400.0 + :rand.uniform() * 40,
            3000.0 + :rand.uniform() * 40 + i,
            -1.0,
            0.0
          )

        s
      end)

    # 80 ticks at 5 units each way closes 800 units: the groups cross and part again
    ViewSim.run(sim, 160 * @scale)
  end

  test "map corners and edges: walls clamp the walkers" do
    :rand.seed(:exsss, {3, 3, 3})

    sim =
      ViewSim.new()
      |> populate(70, {0, 0, 200, 200})
      |> populate(70, {9800, 0, 200, 200})
      |> populate(70, {0, 9800, 200, 200})
      |> populate(70, {9800, 9800, 200, 200})

    sim = run_wander(sim, 100 * @scale)

    assert Enum.all?(sim.players, fn {_, p} ->
             p.x >= 0 and p.x <= 10_000 and p.y >= 0 and p.y <= 10_000
           end)
  end

  test "joins, disconnects and reused slots" do
    :rand.seed(:exsss, {5, 5, 5})
    sim = ViewSim.new() |> populate(150, {1000, 1000, 400, 400})

    sim =
      Enum.reduce(1..(120 * @scale), sim, fn _, s ->
        ids = Map.keys(s.players)
        # some leave, as many join (they take the slots that just went free)
        leavers = Enum.take_random(ids, :rand.uniform(6) - 1)
        s = Enum.reduce(leavers, s, &ViewSim.leave(&2, &1))
        s = populate(s, length(leavers), {1000, 1000, 400, 400})
        s |> wander() |> ViewSim.step()
      end)

    assert map_size(sim.players) == 150
  end

  test "players that jump (the game has none, but a jump is `fresh` for 4 ticks)" do
    :rand.seed(:exsss, {8, 1, 8})
    sim = ViewSim.new() |> populate(100, {1000, 1000, 400, 400})

    # the jumpers are not viewers: a viewer that jumps is not supported (the game has no jumps)
    sim =
      Enum.reduce(1..10, sim, fn _, s ->
        {s, _} = ViewSim.join(s, 1200.0, 1200.0, 0.0, 0.0, viewer: false)
        s
      end)

    jumpers = for {id, _} <- sim.players, not Map.has_key?(sim.clients, id), do: id

    sim =
      Enum.reduce(1..(100 * @scale), sim, fn _, s ->
        s =
          Enum.reduce(Enum.take_random(jumpers, 3), s, fn id, s ->
            ViewSim.teleport(s, id, 1000 + :rand.uniform() * 400, 1000 + :rand.uniform() * 400)
          end)

        s |> wander() |> ViewSim.step()
      end)

    assert map_size(sim.players) == 110
  end

  test "players standing exactly on the radii" do
    # viewers at x = 5000; subjects stand at distance d to the east, never moving
    sim = ViewSim.new()
    {sim, v} = ViewSim.join(sim, 5000.0, 5000.0)

    {sim, subjects} =
      Enum.reduce([49.9, 50.0, 50.2, 149.9, 150.0, 154.0, 155.2, 156.0, 400.0], {sim, %{}}, fn d,
                                                                                               {s,
                                                                                                acc} ->
        {s, id} = ViewSim.join(s, 5000.0 + d, 5000.0)
        {s, Map.put(acc, d, id)}
      end)

    sim = ViewSim.run(sim, 16)
    client = sim.clients[v]

    for d <- [49.9, 50.0, 149.9, 150.0] do
      assert Map.fetch!(client.last_rec, subjects[d]) >= sim.tick - 4, "#{d} unseen"
    end

    # every tick for the near ones
    assert Map.fetch!(client.last_rec, subjects[49.9]) == sim.tick - 1
    assert Map.fetch!(client.last_rec, subjects[50.0]) == sim.tick - 1
    # beyond 155: never known
    for d <- [155.2, 156.0, 400.0], do: refute(MapSet.member?(client.known, subjects[d]))
  end

  test "players on the borders of the 32-unit cells, viewers too" do
    :rand.seed(:exsss, {2, 4, 6})

    # subjects exactly on, and a sixteenth either side of, the cell borders around (5024, 5024); they stand still,
    # the viewers walk through the lattice so every radius and every border is crossed
    offsets = [-0.0625, 0.0, 0.0625]
    sim = ViewSim.new()

    sim =
      for cx <- 0..9,
          cy <- 0..9,
          ox <- offsets,
          oy <- offsets,
          rem(cx * 3 + cy + round(ox * 16) + round(oy * 16), 2) == 0,
          reduce: sim do
        s ->
          {s, _} =
            ViewSim.join(s, 4864.0 + cx * 32 + ox, 4864.0 + cy * 32 + oy, 0.0, 0.0, viewer: false)

          s
      end

    sim =
      Enum.reduce(0..7, sim, fn i, s ->
        {s, _} = ViewSim.join(s, 4992.0 + i * 32, 5008.0 + i * 16, 1.0, 0.0)
        {s, _} = ViewSim.join(s, 5024.0, 4992.0 + i * 32, 0.0, 1.0)
        s
      end)

    assert map_size(sim.players) > 400
    ViewSim.run(sim, 90 * @scale)
  end

  test "thousands of players in one cell" do
    :rand.seed(:exsss, {9, 9, 1})

    # 3,000 standing in 20x20 units (one cell, or four): one run of thousands of entries; viewers around and inside it
    sim = populate(ViewSim.new(), 3000, {5000, 5000, 20, 20}, false)

    sim =
      Enum.reduce(sim.players, sim, fn {id, _}, s -> %{s | clients: Map.delete(s.clients, id)} end)

    sim =
      Enum.reduce(1..10, sim, fn i, s ->
        elem(ViewSim.join(s, 5010.0 + i * 15 - 80, 5010.0, 1.0, 0.0), 0)
      end)

    sim =
      Enum.reduce(1..3, sim, fn _, s -> elem(ViewSim.join(s, 5010.0, 5010.0, 0.0, 0.0), 0) end)

    sim = ViewSim.run(sim, 24 * @scale)
    assert Enum.any?(sim.clients, fn {_, c} -> MapSet.size(c.known) >= 3000 end)
  end

  test "a viewer called again after more than 4 ticks surveys at once, whatever its cadence" do
    alias NetherFarm.{Snapshot, Wire}
    vid = Snapshot.next_id()
    vslot = Stream.repeatedly(fn -> ViewNif.slot_alloc(vid) end) |> Enum.find(&(rem(&1, 4) == 0))
    nid = Snapshot.next_id()
    nslot = ViewNif.slot_alloc(nid)
    Snapshot.put_info(nid, Wire.info(nid, "n"))
    vrec = Wire.state_record(vid, 500.0, 500.0, 0)
    nrec = Wire.state_record(nid, 590.0, 500.0, 0)
    build = fn -> List.to_tuple(for o <- 0..15, do: Snapshot.build(o)) end
    view = fn tables, tick -> ViewNif.view(tables, vslot, vid, 500 * 16, 500 * 16, tick, []) end

    # tick 100: the viewer's first call, a survey; nobody else is there
    Snapshot.publish(16, [{vrec, 0, vslot, 0}], 100)
    assert {[], 0, []} = view.(build.(), 100)

    # tick 105 (cadence: not a survey tick): n has been there for long, but 5 ticks passed since the last survey
    Snapshot.publish(16, [{vrec, 0, vslot, 0}, {nrec, 0, nslot, 0}], 105)
    {_, _, bodies} = view.(build.(), 105)
    assert Enum.any?(bodies, &(:binary.match(&1, Wire.info(nid, "n")) != :nomatch))
  end

  test "an empty world, a lone viewer, players outside the grid" do
    sim = ViewSim.run(ViewSim.new(), 3)
    {sim, v} = ViewSim.join(sim, 5000.0, 5000.0)
    sim = ViewSim.run(sim, 6)
    assert MapSet.size(sim.clients[v].known) == 0

    # a record far outside the grid (and one at the world's far corner) is in nobody's view, and breaks nothing
    id = NetherFarm.Snapshot.next_id()
    slot = ViewNif.slot_alloc(id)
    NetherFarm.Snapshot.put_info(id, NetherFarm.Wire.info(id, "far"))
    rec = fn x, y -> NetherFarm.Wire.state_record(id, x, y, 0) end
    NetherFarm.Snapshot.publish(16, [{rec.(-900.0, 5000.0), 0, slot, 0}], sim.tick)
    tables = List.to_tuple(for o <- 0..15, do: NetherFarm.Snapshot.build(o))

    assert {[], 0, _} =
             ViewNif.view(tables, sim.players[v].slot, v, 5000 * 16, 5000 * 16, sim.tick, [])

    NetherFarm.Snapshot.publish(16, [{rec.(10_000.0, 10_000.0), 0, slot, 0}], sim.tick + 2)
    tables = List.to_tuple(for o <- 0..15, do: NetherFarm.Snapshot.build(o))

    assert {[{1, _}], 1, _} =
             ViewNif.view(tables, sim.players[v].slot, v, 9990 * 16, 9990 * 16, sim.tick + 2, [])
  end

  describe "the set of a slot" do
    test "a viewer that leaves, and a slot that is reused, never inherit an old set" do
      :rand.seed(:exsss, {6, 6, 6})
      sim = ViewSim.new() |> populate(80, {500, 500, 100, 100}, false)
      sim = ViewSim.run(sim, 12)
      {id, p} = Enum.at(sim.players, 3)
      assert length(ViewNif.view_set(p.slot)) == 79

      sim = ViewSim.leave(sim, id)
      assert ViewNif.view_set(p.slot) == []
      # the slot is held back for 200 ticks: a player that joins now gets another one
      {sim, early_id} = ViewSim.join(sim, 520.0, 520.0)
      assert sim.players[early_id].slot != p.slot
      sim = ViewSim.leave(sim, early_id) |> ViewSim.run(201)
      {sim, new_id} = ViewSim.join(sim, 520.0, 520.0)
      # the same slot, a new player: nothing is known at first, then the rules hold for it
      assert sim.players[new_id].slot == p.slot
      assert ViewNif.view_set(p.slot) == []
      ViewSim.run(sim, 12)
      assert length(ViewNif.view_set(p.slot)) == 79
      assert id not in ViewNif.view_set(p.slot)
    end

    test "a slot whose owner id changes without slot_free starts over (a stale set is never used)" do
      sim = ViewSim.new()
      {sim, a} = ViewSim.join(sim, 100.0, 100.0)
      {sim, _b} = ViewSim.join(sim, 120.0, 100.0)
      sim = ViewSim.run(sim, 6)
      slot = sim.players[a].slot
      assert length(ViewNif.view_set(slot)) == 1
      # a view for another id on the same slot: the old set is dropped, not extended
      tables = List.to_tuple(List.duplicate({<<>>, <<>>}, 16))
      {_spans, _total, bodies} = ViewNif.view(tables, slot, 999, 100 * 16, 100 * 16, sim.tick, [])
      assert ViewNif.view_set(slot) == []
      assert is_list(bodies)
    end

    test "a view after a gap of 4 ticks or more is a full survey" do
      alias NetherFarm.{Snapshot, Wire}

      # viewer V (slot 0) and two others; at tick 10 the others are near, at tick 20 one has gone far
      # away and a third one is near: with no view in between, V must still get exactly that
      ids = for _ <- 1..4, do: Snapshot.next_id()
      slots = for id <- ids, do: ViewNif.slot_alloc(id)
      for id <- ids, do: Snapshot.put_info(id, Wire.info(id, "p#{id}"))
      [v, a, b, c] = Enum.zip(ids, slots)

      publish = fn tick, positions ->
        Snapshot.publish(
          16,
          for {{id, slot}, {x, y}} <- positions do
            {Wire.state_record(id, x, y, 0), Snapshot.cell(x, y), slot, 0}
          end,
          tick
        )

        List.to_tuple(for o <- 0..15, do: Snapshot.build(o))
      end

      view = fn tables, tick ->
        {id, slot} = v
        {spans, _, bodies} = Snapshot.view_bodies(slot, id, 300.0, 300.0, tick, tables, [])

        {for({_, bin} <- spans, <<rid::32-little, _::binary-size(9) <- bin>>, do: rid),
         ViewSim.parse_bodies(bodies)}
      end

      t1 =
        publish.(10, [
          {v, {300.0, 300.0}},
          {a, {320.0, 300.0}},
          {b, {300.0, 340.0}},
          {c, {5000.0, 5000.0}}
        ])

      {_recs, {infos, []}} = view.(t1, 10)
      assert Enum.sort(infos) == Enum.sort([elem(a, 0), elem(b, 0)])

      t2 =
        publish.(20, [
          {v, {300.0, 300.0}},
          {a, {320.0, 300.0}},
          {b, {900.0, 340.0}},
          {c, {330.0, 300.0}}
        ])

      {recs, {infos, leaves}} = view.(t2, 20)
      assert infos == [elem(c, 0)]
      assert leaves == [elem(b, 0)]
      assert elem(c, 0) in recs
      assert elem(a, 0) in recs
      refute elem(b, 0) in recs
    end

    test "a viewer not called for more than 100 ticks starts over: its client is sent every INFO again" do
      alias NetherFarm.{Snapshot, Wire}
      ids = for _ <- 1..3, do: Snapshot.next_id()
      slots = for id <- ids, do: ViewNif.slot_alloc(id)
      for id <- ids, do: Snapshot.put_info(id, Wire.info(id, "p#{id}"))
      [v, a, b] = Enum.zip(ids, slots)

      publish = fn tick ->
        pos = [{v, 500.0}, {a, 520.0}, {b, 540.0}]

        Snapshot.publish(
          16,
          for {{id, slot}, x} <- pos do
            {Wire.state_record(id, x, 500.0, 0), Snapshot.cell(x, 500.0), slot, 0}
          end,
          tick
        )

        List.to_tuple(for o <- 0..15, do: Snapshot.build(o))
      end

      view = fn tick ->
        {_, _, bodies} =
          ViewNif.view(publish.(tick), elem(v, 1), elem(v, 0), 500 * 16, 500 * 16, tick, [])

        ViewSim.parse_bodies(bodies)
      end

      {infos, []} = view.(10)
      assert Enum.sort(infos) == Enum.sort([elem(a, 0), elem(b, 0)])
      # the next survey at the cadence (tick 14), nothing new
      assert {[], []} = view.(14)

      # a call 150 ticks later: the set may mean nothing (a slot may have been reused), so it starts over
      {infos, []} = view.(164)
      assert Enum.sort(infos) == Enum.sort([elem(a, 0), elem(b, 0)])
    end

    test "a member that left is dropped at the next survey, with the id it had, whatever the slot holds now" do
      alias NetherFarm.{Snapshot, Wire}
      ids = for _ <- 1..3, do: Snapshot.next_id()
      slots = for id <- ids, do: ViewNif.slot_alloc(id)
      for id <- ids, do: Snapshot.put_info(id, Wire.info(id, "p#{id}"))
      [{vid, vslot}, {aid, aslot}, {bid, bslot}] = Enum.zip(ids, slots)

      publish = fn tick, who ->
        Snapshot.publish(
          16,
          for {id, slot, x} <- who do
            {Wire.state_record(id, x, 500.0, 0), Snapshot.cell(x, 500.0), slot, 0}
          end,
          tick
        )

        List.to_tuple(for o <- 0..15, do: Snapshot.build(o))
      end

      view = fn tick, who ->
        {_, _, bodies} =
          ViewNif.view(publish.(tick, who), vslot, vid, 500 * 16, 500 * 16, tick, [])

        ViewSim.parse_bodies(bodies)
      end

      all = [{vid, vslot, 500.0}, {aid, aslot, 520.0}, {bid, bslot, 540.0}]
      assert {[_, _], []} = view.(20, all)
      # a leaves (its slot is freed: the table entry dies at once), b stays
      ViewNif.slot_free(aslot)

      {_, leaves} =
        Enum.reduce(21..24, {nil, []}, fn tick, {_, acc} ->
          {i, l} = view.(tick, [{vid, vslot, 500.0}, {bid, bslot, 540.0}])
          assert i == []
          {nil, acc ++ l}
        end)

      assert leaves == [aid]
    end

    test "a player freed after the grid was built is not a member (no INFO, no bit in the set, no record)" do
      alias NetherFarm.{Snapshot, Wire}
      ids = for _ <- 1..4, do: Snapshot.next_id()
      slots = for id <- ids, do: ViewNif.slot_alloc(id)
      for id <- ids, do: Snapshot.put_info(id, Wire.info(id, "p#{id}"))
      [{vid, vslot}, {aid, aslot}, {bid, _bslot}, {_cid, cslot}] = Enum.zip(ids, slots)

      # a sits in a cell wholly inside the disc (copied as a run), c in a rim cell (tested entry by entry)
      Snapshot.publish(
        16,
        for {{id, slot}, x} <- Enum.zip(Enum.zip(ids, slots), [500.0, 520.0, 540.0, 640.0]) do
          {Wire.state_record(id, x, 500.0, 0), Snapshot.cell(x, 500.0), slot, 0}
        end,
        20
      )

      tables = List.to_tuple(for o <- 0..15, do: Snapshot.build(o))

      # a and c leave between the grid's build and the call: their table entries are dead, the grid still lists them
      ViewNif.slot_free(aslot)
      ViewNif.slot_free(cslot)
      {spans, total, bodies} = ViewNif.view(tables, vslot, vid, 500 * 16, 500 * 16, 20, [])
      assert {[^bid], []} = ViewSim.parse_bodies(bodies)
      assert ViewNif.view_set(vslot) == [bid]
      refute aid in ViewNif.view_set(vslot)
      # the survey sends b alone: no record of a freed player, and the count says so
      records = for {_k, bin} <- spans, <<id::32-little, _::binary-size(9)>> <- for(<<r::binary-size(13) <- bin>>, do: r), do: id
      assert records == [bid]
      assert total == 1
    end

    test "a far player's record comes on the viewer's survey tick only, within 150.25, byte for byte" do
      alias NetherFarm.{Snapshot, Wire}
      ids = for _ <- 1..5, do: Snapshot.next_id()
      slots = for id <- ids, do: ViewNif.slot_alloc(id)
      for id <- ids, do: Snapshot.put_info(id, Wire.info(id, "p#{id}"))
      [{vid, vslot}, {aid, aslot}, {bid, bslot}, {did, dslot}, {eid, eslot}] = Enum.zip(ids, slots)
      t0 = Enum.find(100..103, fn t -> rem(vslot + t, 4) == 0 end)

      # a is 80 away and d 55 away with flags set (whole cells of the survey disc, d in a rim cell of the near ring),
      # e 140 away with flags set (a rim cell of the survey disc), b 151 away (outside, in the same rim cell)
      who = [{vid, vslot, 100.0, 0}, {aid, aslot, 180.0, 0}, {bid, bslot, 251.0, 0}, {did, dslot, 155.0, 5}, {eid, eslot, 240.0, 7}]

      call = fn tick ->
        Snapshot.publish(
          16,
          for {id, slot, x, fl} <- who do
            {Wire.state_record(id, x, 100.0, fl), Snapshot.cell(x, 100.0), slot, 0}
          end,
          tick
        )

        tables = List.to_tuple(for o <- 0..15, do: Snapshot.build(o))
        {spans, total, _bodies} = ViewNif.view(tables, vslot, vid, 100 * 16, 100 * 16, tick, [])
        recs = for {_k, bin} <- spans, <<r::binary-size(13) <- bin>>, do: r
        assert length(recs) == total
        {total, Enum.sort(recs)}
      end

      both = Enum.sort([Wire.state_record(aid, 180.0, 100.0, 0), Wire.state_record(did, 155.0, 100.0, 5), Wire.state_record(eid, 240.0, 100.0, 7)])

      assert (for tick <- t0..(t0 + 8), do: call.(tick)) ==
               [{3, both}, {0, []}, {0, []}, {0, []}, {3, both}, {0, []}, {0, []}, {0, []}, {3, both}]
    end

    test "a viewer that skipped its survey tick is surveyed 4 ticks after its last survey" do
      alias NetherFarm.{Snapshot, Wire}
      ids = for _ <- 1..2, do: Snapshot.next_id()
      slots = for id <- ids, do: ViewNif.slot_alloc(id)
      for id <- ids, do: Snapshot.put_info(id, Wire.info(id, "p#{id}"))
      [{vid, vslot}, {aid, aslot}] = Enum.zip(ids, slots)
      t0 = Enum.find(100..103, fn t -> rem(vslot + t + 3, 4) == 0 end)

      call = fn tick ->
        Snapshot.publish(
          16,
          for {id, slot, x} <- [{vid, vslot, 100.0}, {aid, aslot, 180.0}] do
            {Wire.state_record(id, x, 100.0, 0), Snapshot.cell(x, 100.0), slot, 0}
          end,
          tick
        )

        tables = List.to_tuple(for o <- 0..15, do: Snapshot.build(o))
        {_spans, total, _bodies} = ViewNif.view(tables, vslot, vid, 100 * 16, 100 * 16, tick, [])
        total
      end

      # the first call (off its phase) surveys; the calls of t0 + 1 .. t0 + 3 are skipped, as is the phase tick t0 + 3
      assert call.(t0) == 1
      assert call.(t0 + 4) == 1
      assert call.(t0 + 5) == 0
    end
  end
end
