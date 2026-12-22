defmodule NetherFarm.P1NativeTest do
  # Native phase 1 (c_src/p1_core.c) against the Elixir it replaced: `Player.apply_msg`/`Player.move`
  # (Movement, Terrain) and the records `Shard` used to publish (`Wire.state_record`, `Snapshot.fresh?`).
  # The model keeps the old per-player Elixir lane; the native lane must be identical to it, bit for bit
  # on the published records, tick after tick. Not async: the slots and the tables are shared.
  use ExUnit.Case, async: false

  import Bitwise

  alias NetherFarm.{Core, Player, SendNif, Snapshot, Terrain, ViewNif, Wire}

  @scale String.to_integer(System.get_env("ROUNDS", "1"))

  setup do
    start_supervised!(Snapshot)
    ViewNif.p1_reset()
    on_exit(fn -> ViewNif.p1_reset() end)
    :ok
  end

  defp f32(v), do: Core.f32(v)

  # directions: ordinary, zero, negative zero, tiny, denormal, huge, near the f32 limit
  defp pick_dir do
    case :rand.uniform(12) do
      1 -> 0.0
      2 -> -0.0
      3 -> f32(1.0e-7 * (:rand.uniform() - 0.5))
      4 -> f32(1.0e-40)
      5 -> f32(1.0e30 * (:rand.uniform() - 0.5))
      6 -> 3.0e38
      7 -> -3.0e38
      8 -> f32(1.0e-3 * (:rand.uniform() - 0.5))
      _ -> f32(2.0 * (:rand.uniform() - 0.5))
    end
  end

  defp mask_bin(cells) do
    for row <- 0..399, col <- 0..399, into: <<>>, do: <<Map.get(cells, {col, row}, 1)>>
  end

  # a terrain: a dense patch (20 x 20 cells at 5000, with masks 0..15) plus plain cells elsewhere
  defp patch_terrain do
    cells = for c <- 200..219, r <- 200..219, into: %{}, do: {{c, r}, :rand.uniform(256) - 1}
    {Terrain.sparse(cells), mask_bin(cells)}
  end

  defp model_join(world, slot, shard, id, x, y, tick) do
    p = %Player{id: id, name: "m", slot: slot, born: tick, x: x, y: y}
    put_in(world.players[slot], {p, shard})
  end

  # a random spawn: the patch, a world edge, or anywhere
  defp spawn do
    case :rand.uniform(4) do
      1 -> {f32(5000.0 + :rand.uniform() * 500), f32(5000.0 + :rand.uniform() * 500)}
      2 -> {f32(:rand.uniform() * 30), f32(9970.0 + :rand.uniform() * 30)}
      3 -> {f32(9970.0 + :rand.uniform() * 30), f32(:rand.uniform() * 30)}
      _ -> {f32(:rand.uniform() * 10_000), f32(:rand.uniform() * 10_000)}
    end
  end

  defp record_of(p), do: Wire.state_record(p.id, p.x, p.y, 0)

  test "the native step is the Elixir one: random messages, terrain, edges, joins, drops, reused slots" do
    :rand.seed(:exsss, {11, 22, 33})
    {terrain, masks} = patch_terrain()
    :ok = ViewNif.p1_terrain(masks)
    shards = 3
    ticks = 250 * @scale
    world = %{players: %{}}

    world =
      Enum.reduce(1..ticks, {world, 0}, fn tick, {world, nid} ->
        # churn: drops, then joins (slots come back reused)
        {world, nid} = churn(world, nid, tick, shards)

        # messages: each player may get MOVEs and LAYERs, in order
        {world, moves} =
          Enum.reduce(world.players, {world, []}, fn {slot, {p, shard}}, {w, moves} ->
            msgs = for _ <- 1..Enum.random([0, 0, 0, 1, 1, 2])//1, do: random_msg()

            {p, moves} =
              Enum.reduce(msgs, {p, moves}, fn msg, {p, moves} ->
                {p2, frames} = Player.apply_msg(p, msg, tick, terrain)

                case msg do
                  {:move, seq, dx, dy} ->
                    {p2,
                     [
                       <<slot::16-little, seq::32-little, dx::float-32-little,
                         dy::float-32-little>>
                       | moves
                     ]}

                  {:layer, _, layer} ->
                    # the native answer is the model's: a reject frame means false
                    assert ViewNif.p1_layer(slot, layer) == (frames == []),
                           "LAYER #{layer} for #{inspect(p)}"

                    {p2, moves}
                end
              end)

            {%{w | players: Map.put(w.players, slot, {p, shard})}, moves}
          end)

        moves = moves |> Enum.reverse() |> IO.iodata_to_binary()

        # one native call per shard (the moves of every shard go to every call: other shards' are ignored)
        lives = for s <- 0..(shards - 1), do: {s, ViewNif.p1_run(s, tick, moves)}

        # the model: move everybody
        players =
          Map.new(world.players, fn {slot, {p, shard}} ->
            {slot, {Player.move(p, terrain), shard}}
          end)

        for {s, live} <- lives do
          want = for {slot, {_p, ^s}} <- players, do: slot
          got = for <<slot::16-little <- live>>, do: slot
          assert Enum.sort(got) == Enum.sort(want), "live slots of shard #{s} at tick #{tick}"
        end

        for {slot, {p, _shard}} <- players do
          fresh = if Snapshot.fresh?(p.born, tick), do: 1, else: 0
          {x, y, dx, dy, layer, seq, rec, fr, rt} = ViewNif.p1_peek(slot, tick)
          assert rec == record_of(p), "record of slot #{slot} at tick #{tick}: #{inspect(p)}"
          assert fr == fresh
          assert rt == (tick &&& 0xFFFF)

          assert {bits(x), bits(y), bits(dx), bits(dy), layer, seq} ==
                   {bits(p.x), bits(p.y), bits(p.dx), bits(p.dy), p.layer, p.move_seq}
        end

        # what the native step wrote is what `put_recs` writes for the same records: the grid built from
        # the table is identical (the table of the tick, and the tick the grid reads, are the native step's)
        native_grid = for strip <- 0..15, do: ViewNif.build(strip)

        :ok =
          ViewNif.put_recs(
            tick,
            for({slot, {p, _}} <- players, do: {record_of(p), 0, slot, if(Snapshot.fresh?(p.born, tick), do: 1, else: 0)})
          )

        assert native_grid == for(strip <- 0..15, do: ViewNif.build(strip)), "grid at tick #{tick}"

        {%{world | players: players}, nid}
      end)
      |> elem(0)

    assert map_size(world.players) > 20
  end

  defp bits(f), do: <<f::float-64>>

  defp random_msg do
    case :rand.uniform(5) do
      1 -> {:layer, 1, Enum.random([0, 0, 1, 2, 3, 3, 4, 5, 200])}
      _ -> {:move, :rand.uniform(0xFFFFFFFF), pick_dir(), pick_dir()}
    end
  end

  defp churn(world, nid, tick, shards) do
    world =
      Enum.reduce(Map.keys(world.players), world, fn slot, w ->
        if :rand.uniform(100) <= 4 do
          :ok = ViewNif.p1_close(slot)
          :ok = ViewNif.slot_free(slot)
          %{w | players: Map.delete(w.players, slot)}
        else
          w
        end
      end)

    want = if tick == 1, do: 90, else: Enum.random([0, 1, 2, 4])

    Enum.reduce(1..want//1, {world, nid}, fn _, {w, nid} ->
      id = nid + 1
      slot = ViewNif.slot_alloc(id)
      {x, y} = spawn()
      shard = rem(id, shards)
      :ok = ViewNif.p1_open(slot, shard, id, x, y, tick)
      {model_join(w, slot, shard, id, x, y, tick), id}
    end)
  end

  # ------------------------------------------------------------------ the rest of the contract

  test "moves of a slot that is not this shard's, or not a player, are ignored; slots swap out cleanly" do
    ids = for i <- 1..5, do: {i, ViewNif.slot_alloc(i)}
    for {i, s} <- ids, do: :ok = ViewNif.p1_open(s, rem(i, 2), i, 100.0 * i, 50.0, 0)
    {_, s1} = hd(ids)

    mv = fn slot, dx ->
      <<slot::16-little, 5::32-little, dx::float-32-little, 0.0::float-32-little>>
    end

    # shard 0 gets a move for a shard 1 player (id 1 is shard 1): nothing; a free slot: nothing
    live0 = ViewNif.p1_run(0, 1, mv.(s1, 1.0) <> mv.(60_000, 1.0))
    assert byte_size(live0) == 2 * 2
    {x, _, dx, _, _, seq, _, _, _} = ViewNif.p1_peek(s1, 1)
    assert {x, dx, seq} == {100.0, 0.0, 0}
    live1 = ViewNif.p1_run(1, 2, mv.(s1, 1.0))
    assert byte_size(live1) == 3 * 2
    assert {105.0, _, 1.0, _, _, 5, _, _, _} = ViewNif.p1_peek(s1, 2)

    # close the first of the list: the last takes its place, nobody is lost or doubled
    {_, s2} = Enum.at(ids, 1)
    :ok = ViewNif.p1_close(s2)
    :ok = ViewNif.p1_close(s2)
    live0 = for <<s::16-little <- ViewNif.p1_run(0, 3, <<>>)>>, do: s
    assert Enum.sort(live0) == Enum.sort([elem(Enum.at(ids, 3), 1)])
    assert :inactive = ViewNif.p1_peek(s2, 3)
    # open the same slot twice: it is in the list once
    s5 = elem(Enum.at(ids, 4), 1)
    :ok = ViewNif.p1_open(s5, 0, 5, 1.0, 1.0, 3)
    live0 = for <<s::16-little <- ViewNif.p1_run(0, 4, <<>>)>>, do: s
    assert Enum.sort(live0) == Enum.sort([elem(Enum.at(ids, 3), 1), s5])
    assert byte_size(ViewNif.p1_run(1, 4, <<>>)) == 2 * 2
    # a shard with nobody
    assert <<>> = ViewNif.p1_run(7, 4, <<>>)
  end

  test "what it is given is checked" do
    assert_raise ArgumentError, fn -> ViewNif.p1_run(0, 1, <<1, 2, 3>>) end
    assert_raise ArgumentError, fn -> ViewNif.p1_run(64, 1, <<>>) end
    assert_raise ArgumentError, fn -> ViewNif.p1_open(70_000, 0, 1, 1.0, 1.0, 0) end
    assert_raise ArgumentError, fn -> ViewNif.p1_open(1, 64, 1, 1.0, 1.0, 0) end
    assert_raise ArgumentError, fn -> ViewNif.p1_close(70_000) end
    assert_raise ArgumentError, fn -> ViewNif.p1_terrain(<<1, 2>>) end
    assert_raise ArgumentError, fn -> ViewNif.p1_layer(70_000, 0) end
    assert false == ViewNif.p1_layer(5, 0)
  end

  # ------------------------------------------------------------------ TICK_END's layer and move_seq

  defp drain_tick_ends(rx, acc \\ []) do
    case :gen_udp.recv(rx, 0, 30) do
      {:ok, {_, _, d}} -> drain_tick_ends(rx, [tick_end_of(d) | acc])
      {:error, :timeout} -> acc |> Enum.reverse() |> Enum.reject(&is_nil/1)
    end
  end

  # the TICK_END frame of a datagram, as {tick, move_seq, x, y, layer}
  defp tick_end_of(d) do
    case :binary.match(d, <<19, 0, 0x87>>) do
      {at, _} ->
        <<_::binary-size(^at + 3), tick::32-little, seq::32-little, x::float-32-little,
          y::float-32-little, _flags, layer, _::binary>> = d

        {tick, seq, x, y, layer}

      :nomatch ->
        nil
    end
  end

  test "TICK_END says the player's layer and move_seq, a busy session catches up next tick" do
    {:ok, tx} =
      :gen_udp.open(0, [{:inet_backend, :socket}, :binary, active: false, sndbuf: 1 <<< 22])

    {:ok, rx} = :gen_udp.open(0, [:binary, active: false, recbuf: 1 <<< 22])
    {:ok, port} = :inet.port(rx)
    batch = ViewNif.sess_batch_new(1 <<< 20)
    id = 777
    slot = ViewNif.slot_alloc(id)
    cell = {Core.f32(500.0) |> Kernel./(25) |> trunc(), 4}
    assert cell == {20, 4}
    :ok = ViewNif.p1_terrain(mask_bin(%{{20, 4} => 5, {21, 4} => 5}))
    :ok = ViewNif.sess_open(slot, id, SendNif.sockaddr({{127, 0, 0, 1}, port}), 9, 1)
    :ok = ViewNif.p1_open(slot, 0, id, 500.0, 100.0, 0)

    mv = fn seq, dx, dy ->
      <<slot::16-little, seq::32-little, dx::float-32-little, dy::float-32-little>>
    end

    run = fn tick, moves ->
      ViewNif.p1_run(0, tick, moves)
      tables = List.to_tuple(for strip <- 0..15, do: ViewNif.build(strip))
      ViewNif.sess_run(batch, SendNif.fd(tx), tables, tick, <<slot::16-little>>, 0)
      drain_tick_ends(rx)
    end

    # tick 1: before any message layer 0, move_seq 0; tick 2 a MOVE; tick 3 a LAYER the cell allows
    assert [{1, 0, 500.0, 100.0, 0}] = run.(1, <<>>)
    assert [{2, 9, 500.0, y, 0}] = run.(2, mv.(9, 0.0, 1.0))
    assert y == 105.0
    assert ViewNif.p1_layer(slot, 3) == false
    assert [{3, 9, _, _, 0}] = run.(3, <<>>)
    # the cell (20, 4): x 500..525, y 100..125: allows layers 0 and 2
    assert ViewNif.p1_layer(slot, 2)
    assert [{4, 9, _, _, 2}] = run.(4, <<>>)
    assert [{5, 10, _, _, 2}] = run.(5, mv.(10, 0.0, 0.0))

    # the session is busy (a stale chunk holds it): the step runs but writes nothing to the session, and
    # the report catches up on the next tick
    assert :ok = ViewNif.sess_hold(slot, true)
    ViewNif.p1_run(0, 6, mv.(11, 1.0, 0.0))
    assert :ok = ViewNif.sess_hold(slot, false)
    tables = List.to_tuple(for strip <- 0..15, do: ViewNif.build(strip))
    ViewNif.sess_run(batch, SendNif.fd(tx), tables, 6, <<slot::16-little>>, 0)
    assert [{6, 10, _, _, 2}] = drain_tick_ends(rx)
    assert [{7, 11, _, _, 2}] = run.(7, <<>>)
    :gen_udp.close(tx)
    :gen_udp.close(rx)
  end
end
