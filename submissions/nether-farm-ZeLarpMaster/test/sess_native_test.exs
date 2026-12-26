defmodule NetherFarm.SessNativeTest do
  # The native sessions (c_src/sess_core.c): the phase 2 chunk (view, reliable queue, pack, send) must
  # send the bytes that the Elixir path sent: `ViewNif.view/7`, the reliable lane (ReliableModel, the old
  # Session code) and `Wire.pack_tick_spans/7`. Real loopback sockets. Not async: set_gso is global and
  # the slots are shared.
  use ExUnit.Case, async: false

  import Bitwise

  alias NetherFarm.{Core, ReliableModel, SendNif, Snapshot, ViewNif, Wire}

  @scale String.to_integer(System.get_env("ROUNDS", "1"))
  @ip {127, 0, 0, 1}

  setup do
    start_supervised!(Snapshot)
    was = ViewNif.sess_gso_enabled()
    on_exit(fn -> ViewNif.sess_set_gso(was) end)

    {:ok, tx} =
      :gen_udp.open(0, [{:inet_backend, :socket}, :binary, active: false, sndbuf: 1 <<< 24])

    {:ok, rx} = :gen_udp.open(0, [:binary, active: false, recbuf: 1 <<< 26])
    {:ok, port} = :inet.port(rx)

    {:ok,
     fd: SendNif.fd(tx),
     rx: rx,
     addr: SendNif.sockaddr({@ip, port}),
     batch: ViewNif.sess_batch_new(1 <<< 20),
     slots: :ets.new(:slots, [:public, :bag])}
  end

  # ------------------------------------------------------------------ helpers

  defp f32(v), do: Core.f32(v)

  defp new_slot(ctx, id) do
    slot = ViewNif.slot_alloc(id)
    true = is_integer(slot)
    :ets.insert(ctx.slots, {:slot, slot})
    slot
  end

  defp new_slot_like(ctx, id, like) do
    slot = new_slot(ctx, id)
    if rem(slot, 4) == rem(like, 4), do: slot, else: new_slot_like(ctx, id, like)
  end

  # a player: its id, slot and where it is
  defp player(ctx, id, x, y, opts \\ []) do
    %{
      id: id,
      slot: new_slot(ctx, id),
      x: f32(x),
      y: f32(y),
      born: Keyword.get(opts, :born, 0),
      layer: 0,
      move_seq: 0
    }
  end

  defp publish(players, tick) do
    Snapshot.publish(
      16,
      for p <- players do
        {Wire.state_record(p.id, p.x, p.y, 0), Snapshot.cell(p.x, p.y), p.slot,
         if(Snapshot.fresh?(p.born, tick), do: 1, else: 0)}
      end,
      tick
    )

    List.to_tuple(for owner <- 0..15, do: Snapshot.build(owner))
  end

  defp ctl(players),
    do:
      IO.iodata_to_binary(
        for p <- players, do: <<p.slot::16-little, p.layer, p.move_seq::32-little>>
      )

  defp slots_bin(slots), do: IO.iodata_to_binary(for s <- slots, do: <<s::16-little>>)

  defp open(ctx, p, sid, rn \\ 1) do
    :ok = ViewNif.sess_open(p.slot, p.id, ctx.addr, sid, rn)
    :ok = ViewNif.sess_ctl(ctl([p]))
  end

  defp run(ctx, tables, tick, slots, prof \\ 0),
    do: ViewNif.sess_run(ctx.batch, ctx.fd, tables, tick, slots_bin(slots), prof)

  # what reached the sink, by session id (the datagrams of one viewer, in arrival order)
  defp drain(rx, acc \\ %{}) do
    case :gen_udp.recv(rx, 0, 20) do
      {:ok, {_, _, <<5, sid::32-little, _::binary>> = d}} ->
        drain(rx, Map.update(acc, sid, [d], &[d | &1]))

      {:error, :timeout} ->
        Map.new(acc, fn {k, v} -> {k, Enum.reverse(v)} end)
    end
  end

  defp parse(
         <<5, sid::32-little, ack::32-little, tick::32-little, rel_next::32-little, seg, nseg,
           nrel::16-little, rest::binary>>
       ) do
    {rels, rest} = take_rels(rest, nrel, [])

    %{
      sid: sid,
      ack: ack,
      tick: tick,
      rel_next: rel_next,
      seg: seg,
      nseg: nseg,
      rels: rels,
      frames: frames(rest, [])
    }
  end

  defp take_rels(rest, 0, acc), do: {Enum.reverse(acc), rest}

  defp take_rels(
         <<seq::32-little, len::16-little, body::binary-size(len), rest::binary>>,
         n,
         acc
       ),
       do: take_rels(rest, n - 1, [{seq, body} | acc])

  defp frames(<<>>, acc), do: Enum.reverse(acc)

  # zero padding: nothing follows it
  defp frames(<<0>>, acc), do: Enum.reverse(acc)

  defp frames(<<0, 0, rest::binary>>, acc) do
    assert rest == :binary.copy(<<0>>, byte_size(rest))
    Enum.reverse(acc)
  end

  defp frames(<<len::16-little, f::binary-size(len), rest::binary>>, acc),
    do: frames(rest, [f | acc])

  # the ids of the STATE records in a viewer's datagrams
  defp record_ids(dgrams) do
    for d <- dgrams,
        <<0x82, _tick::32-little, n::16-little, recs::binary-size(n * 13)>> <- parse(d).frames,
        <<id::32-little, _::72 <- recs>>,
        do: id
  end

  defp rels_of(dgrams), do: Enum.flat_map(dgrams, &parse(&1).rels) |> Enum.uniq() |> Enum.sort()

  defp reject_frame(n), do: Wire.reject(3, rem(n, 200))

  # ------------------------------------------------------------------ the whole chunk against the Elixir path

  # the pool pads its datagrams unless NF_PADSEG=0 (1395: header, frame header and whole records)
  defp pad_seg, do: if(System.get_env("NF_PADSEG") != "0", do: 1395)

  # Two identical worlds, each viewer twice: world A through view/7 + the Elixir lane + pack_tick_spans,
  # world B through one sess_run per tick. Events, acks (random, so lost, repeated and out of order),
  # positions, the resends: the datagrams of every viewer must be the same bytes.
  defp differential(ctx, ticks, opts) do
    :rand.seed(:exsss, {Keyword.get(opts, :seed, 1), 2, 3})
    n = Keyword.get(opts, :players, 70)
    nv = Keyword.get(opts, :viewers, 28)
    size = Keyword.get(opts, :size, 450)
    t0 = 1000

    base =
      for i <- 1..n do
        a = :rand.uniform() * 6.283185307

        %{
          id: 100 + i,
          x: f32(:rand.uniform() * size),
          y: f32(:rand.uniform() * size),
          dx: f32(:math.cos(a)),
          dy: f32(:math.sin(a)),
          born: t0 - 1,
          layer: 0,
          move_seq: 0
        }
      end

    wa = for p <- base, do: Map.put(p, :slot, new_slot(ctx, p.id))

    # the survey cadence depends on slot mod 4: the twin of a viewer gets a slot of the same residue
    wb = for p <- wa, do: Map.put(p, :slot, new_slot_like(ctx, p.id, p.slot))

    viewers =
      for {{a, b}, i} <- Enum.zip(wa, wb) |> Enum.with_index(), i < nv do
        sid = 5000 + i
        open(ctx, b, sid, 1)
        %{a: a, b: b, sid: sid, model: ReliableModel.new(), rn: 1}
      end

    {_, _} =
      Enum.reduce(t0..(t0 + ticks - 1), {base, viewers}, fn tick, {players, viewers} ->
        players = wander(players)
        pa = for {p, a} <- Enum.zip(players, wa), do: %{p | id: p.id} |> Map.put(:slot, a.slot)
        pb = for {p, b} <- Enum.zip(players, wb), do: Map.put(p, :slot, b.slot)
        tables_a = publish(pa, tick)
        by_id_a = Map.new(pa, &{&1.id, &1})

        viewers =
          for v <- viewers do
            frames = events(tick)
            ack = if :rand.uniform() < 0.5, do: :rand.uniform(v.model.next_seq + 2) - 1, else: nil
            rn = if :rand.uniform() < 0.3, do: v.rn + :rand.uniform(3) - 1, else: v.rn
            model = if ack, do: ReliableModel.ack(v.model, ack), else: v.model

            if ack,
              do: assert(:ok = ViewNif.sess_rx(v.b.slot, ack, rn)),
              else: assert(:ok = ViewNif.sess_rx(v.b.slot, 0, rn))

            if frames != [],
              do: assert(:ok = ViewNif.sess_events(v.b.slot, IO.iodata_to_binary(frames)))

            %{v | model: model, rn: rn} |> Map.put(:frames, frames)
          end

        # path A first: the grid holds every player published for the tick, so the twin worlds take
        # turns: A is viewed and then retired (zero records) before B is published
        a_views =
          Map.new(viewers, fn v ->
            p = Map.fetch!(by_id_a, v.a.id)

            {v.sid,
             ViewNif.view(
               tables_a,
               p.slot,
               p.id,
               trunc(p.x * 16),
               trunc(p.y * 16),
               tick,
               v.frames
             )}
          end)

        Snapshot.publish(16, for(p <- pa, do: {<<0::104>>, 0, p.slot, 0}), tick)
        tables_b = publish(pb, tick)
        :ok = ViewNif.sess_ctl(ctl(pb))

        # path B: the chunk, the slots in a random order, in two chunks sometimes
        order = Enum.shuffle(for v <- viewers, do: v.b.slot)

        {c1, c2} =
          Enum.split(
            order,
            if(:rand.uniform() < 0.5, do: length(order), else: div(length(order), 2))
          )

        for c <- [c1, c2], c != [] do
          assert {_, 0, 0, _, _, _, _, _, 0, 0, []} = run(ctx, tables_b, tick, c, 1)
        end

        got = drain(ctx.rx)

        viewers =
          for v <- viewers do
            p = Map.fetch!(by_id_a, v.a.id)

            {spans, _total, bodies} = Map.fetch!(a_views, v.sid)

            model = ReliableModel.enqueue_bodies(v.model, bodies)
            {rels, model} = ReliableModel.due(model, tick)
            te = Wire.tick_end(tick, p.move_seq, p.x, p.y, 0, p.layer)

            expected =
              Wire.pack_tick_spans(v.sid, v.rn, tick, model.next_seq, rels, spans, te, pad_seg())
              |> Enum.map(&IO.iodata_to_binary/1)

            actual = Map.get(got, v.sid, [])

            assert Enum.sort(actual) == Enum.sort(expected),
                   "viewer #{v.sid} at tick #{tick}: got #{inspect(Enum.map(actual, &summary/1))}, expected #{inspect(Enum.map(expected, &summary/1))}"

            {rn, ns, qb, queue, dead} = ViewNif.sess_info(v.b.slot)
            assert {rn, ns, qb, dead} == {v.rn, model.next_seq, model.out_bytes, model.dead}
            assert queue == for({seq, _, sent} <- model.out, do: {seq, sent || -1})
            %{v | model: model}
          end

        {players, viewers}
      end)

    :ok
  end

  defp summary(d) do
    p = parse(d)

    %{
      p
      | frames: for(f <- p.frames, do: {byte_size(f), binary_part(f, 0, min(byte_size(f), 12))})
    }
  end

  defp wander(players) do
    for p <- players do
      {dx, dy} =
        if :rand.uniform() < 0.05 do
          a = :rand.uniform() * 6.283185307
          {f32(:math.cos(a)), f32(:math.sin(a))}
        else
          {p.dx, p.dy}
        end

      %{
        p
        | dx: dx,
          dy: dy,
          x: along(p.x, dx),
          y: along(p.y, dy),
          layer: :rand.uniform(4) - 1,
          move_seq: p.move_seq + :rand.uniform(3) - 1
      }
    end
  end

  defp along(v, d), do: f32(v + f32(d * 5.0)) |> max(0.0) |> min(10_000.0)

  # frames queued for a viewer this tick, oldest first: none mostly, sometimes several, sometimes big
  defp events(tick) do
    case :rand.uniform(20) do
      1 -> [Wire.hotspot(tick, 1.0, 2.0, 30.0), reject_frame(tick)]
      2 -> for i <- 1..3, do: Wire.result(i, rem(i, 3), tick * 1000)
      3 -> for i <- 1..3, do: <<598::16-little, 0x85, :binary.copy(<<i>>, 597)::binary>>
      4 -> [<<1198::16-little, 0x85, :binary.copy(<<7>>, 1197)::binary>>]
      5 -> [reject_frame(tick)]
      _ -> []
    end
  end

  test "the native chunk sends the bytes of the Elixir path (GSO on)", ctx do
    ViewNif.sess_set_gso(true)
    differential(ctx, 90 * @scale, seed: 1)
  end

  test "the same without GSO, and with a crowd", ctx do
    ViewNif.sess_set_gso(false)
    differential(ctx, 40 * @scale, seed: 2, players: 90, viewers: 40, size: 250)
  end

  # enough players per cell that the views copy long runs of records
  test "the same in a dense crowd", ctx do
    ViewNif.sess_set_gso(true)
    differential(ctx, 12 * @scale, seed: 3, players: 900, viewers: 24, size: 250)
  end

  # ------------------------------------------------------------------ the reliable lane

  test "messages are numbered from 1, sent at once, and resent every 5 ticks until acked", ctx do
    v = player(ctx, 9001, 100.0, 100.0)
    open(ctx, v, 77)
    tables = publish([v], 10)
    a = reject_frame(1)
    b = reject_frame(2)
    assert :ok = ViewNif.sess_events(v.slot, a <> b)
    run(ctx, tables, 10, [v.slot])

    assert [%{rels: [{1, body}], rel_next: 2, sid: 77, tick: 10}] =
             drain(ctx.rx)[77] |> Enum.map(&parse/1)

    assert body == a <> b
    assert {1, 2, _, [{1, 10}], false} = ViewNif.sess_info(v.slot)

    assert :ok = ViewNif.sess_events(v.slot, reject_frame(3))

    # every tick has a datagram; the resend of 1 is due exactly at 15, 20; 2 is new at 11
    sent =
      for t <- 11..26 do
        run(ctx, publish([v], t), t, [v.slot])
        {t, rels_of(drain(ctx.rx)[77])}
      end

    seqs = fn t -> sent |> List.keyfind(t, 0) |> elem(1) |> Enum.map(&elem(&1, 0)) end
    assert seqs.(11) == [2]

    for t <- [12, 13, 14, 17, 18, 19, 22, 23, 24], do: assert(seqs.(t) == [], "tick #{t}")
    assert for(t <- [15, 20, 25], do: seqs.(t)) == [[1], [1], [1]]
    assert for(t <- [16, 21, 26], do: seqs.(t)) == [[2], [2], [2]]
  end

  test "acks that are late, repeated or out of order only free what they cover", ctx do
    v = player(ctx, 9002, 100.0, 100.0)
    open(ctx, v, 78)

    for t <- 1..4 do
      assert :ok = ViewNif.sess_events(v.slot, reject_frame(t))
      run(ctx, publish([v], t), t, [v.slot])
    end

    seqs = fn ->
      {_, _, _, q, _} = ViewNif.sess_info(v.slot)
      Enum.map(q, &elem(&1, 0))
    end

    assert seqs.() == [1, 2, 3, 4]
    assert :ok = ViewNif.sess_rx(v.slot, 3, 1)
    assert seqs.() == [3, 4]
    # an older ack arrives late, the same one twice: nothing changes
    assert :ok = ViewNif.sess_rx(v.slot, 2, 1)
    assert :ok = ViewNif.sess_rx(v.slot, 3, 1)
    assert :ok = ViewNif.sess_rx(v.slot, 0, 1)
    assert seqs.() == [3, 4]
    {_, _, bytes, _, _} = ViewNif.sess_info(v.slot)
    assert bytes == 2 * byte_size(reject_frame(1))
    # an ack from the future takes everything, and numbering goes on
    assert :ok = ViewNif.sess_rx(v.slot, 99, 5)
    assert seqs.() == []
    assert :ok = ViewNif.sess_events(v.slot, reject_frame(5))
    run(ctx, publish([v], 5), 5, [v.slot])
    assert {5, 6, _, [{5, 5}], false} = ViewNif.sess_info(v.slot)
    # the ack field of the datagrams is recv_next as the shard last said it
    assert [%{ack: 5}] = drain(ctx.rx)[78] |> Enum.take(-1) |> Enum.map(&parse/1)
  end

  test "a client far behind: resent, then dropped past 512 KB, and nothing more is queued", ctx do
    v = player(ctx, 9003, 100.0, 100.0)
    open(ctx, v, 79)
    big = <<1198::16-little, 0x85, :binary.copy(<<7>>, 1197)::binary>>
    model = ReliableModel.new()

    {model, dead_at} =
      Enum.reduce(1..8, {model, nil}, fn t, {model, dead_at} ->
        assert :ok = ViewNif.sess_events(v.slot, :binary.copy(big, 100))
        {_, _, _, _, _, _, _, _, 0, 0, dead} = run(ctx, publish([v], t), t, [v.slot])
        _ = drain(ctx.rx)

        # each frame is a body of its own at 1,200 bytes (two of them do not fit one body of 1,300)
        model = ReliableModel.enqueue_bodies(model, List.duplicate(big, 100))
        {_, ns, qb, _, d} = ViewNif.sess_info(v.slot)
        assert {ns, qb, d} == {model.next_seq, model.out_bytes, model.dead}
        assert dead == [v.slot] == model.dead
        {model, dead_at || if(dead != [], do: t)}
      end)

    assert model.dead and dead_at == 5
    assert model.out_bytes < 512 * 1024 + 1200
  end

  test "a big burst of reliable messages in one tick grows the batch and arrives", ctx do
    v = player(ctx, 9004, 100.0, 100.0)
    open(ctx, v, 80)

    frames =
      for i <- 1..400, do: <<598::16-little, 0x85, :binary.copy(<<rem(i, 250)>>, 597)::binary>>

    assert :ok = ViewNif.sess_events(v.slot, IO.iodata_to_binary(frames))
    run(ctx, publish([v], 5), 5, [v.slot])
    got = rels_of(drain(ctx.rx)[80])
    # 2 frames of 600 bytes to a body: 200 messages
    assert length(got) == 200
    assert got |> Enum.map(&elem(&1, 1)) |> IO.iodata_to_binary() == IO.iodata_to_binary(frames)
  end

  # ------------------------------------------------------------------ slots, locks, lost chunks

  test "a slot that is freed and reused starts clean", ctx do
    v = player(ctx, 9005, 100.0, 100.0)
    open(ctx, v, 81, 7)
    assert :ok = ViewNif.sess_events(v.slot, reject_frame(1))
    run(ctx, publish([v], 5), 5, [v.slot])
    assert {7, 2, _, [{1, 5}], false} = ViewNif.sess_info(v.slot)
    _ = drain(ctx.rx)

    assert :ok = ViewNif.sess_close(v.slot)
    assert :inactive = ViewNif.sess_rx(v.slot, 1, 1)
    assert :inactive = ViewNif.sess_events(v.slot, reject_frame(2))
    assert {1, 1, 0, [], false} = ViewNif.sess_info(v.slot)
    # a chunk that still lists the closed slot sends nothing for it
    assert {0, 0, 0, 0, 0, _, _, _, 0, 0, []} = run(ctx, publish([v], 6), 6, [v.slot])
    assert drain(ctx.rx) == %{}

    # the slot comes back for another player (the old events are not sent to it)
    :ok = ViewNif.slot_free(v.slot)
    w = %{player(ctx, 9006, 100.0, 100.0) | born: 0}
    open(ctx, w, 82, 3)
    assert {3, 1, 0, [], false} = ViewNif.sess_info(w.slot)
    run(ctx, publish([w], 7), 7, [w.slot])
    assert [%{sid: 82, rels: [], ack: 3, rel_next: 1}] = drain(ctx.rx)[82] |> Enum.map(&parse/1)
    assert drain(ctx.rx) == %{}

    # the chunk lists a slot whose player is not in this tick's table: nothing for it
    assert {0, _, _, _, _, _, _, _, 0, 0, []} = run(ctx, publish([], 8), 8, [w.slot])
    assert drain(ctx.rx) == %{}
  end

  test "a viewer whose session is busy is skipped and surveyed again by its next call", ctx do
    # a viewer at the middle, and neighbors 60..140 units away: every one of them in the far ring, each
    # due in another quarter of the 4-tick cycle
    v = player(ctx, 9100, 500.0, 500.0)
    others = for i <- 1..8, do: player(ctx, 9100 + i, 500.0 + 60 + i * 10, 500.0 + rem(i, 3) * 5)
    players = [v | others]
    open(ctx, v, 90)
    ids = for o <- others, do: o.id

    # settled: after 8 ticks the viewer knows everyone, and it gets each far record once in 4 ticks
    for t <- 100..107 do
      run(ctx, publish(players, t), t, [v.slot])
      _ = drain(ctx.rx)
    end

    # a stale chunk holds the session on tick 108: skipped, counted, nothing sent for it
    assert :ok = ViewNif.sess_hold(v.slot, true)
    assert {0, _, _, _, _, _, _, _, 0, 1, []} = run(ctx, publish(players, 108), 108, [v.slot])
    assert drain(ctx.rx) == %{}
    assert :busy = ViewNif.sess_hold(v.slot, true)
    assert :busy = ViewNif.sess_info(v.slot)
    assert :ok = ViewNif.sess_hold(v.slot, false)

    # the next calls: the records owed come back within a cycle, with no INFO or LEAVE again
    got =
      for tick <- 109..113 do
        run(ctx, publish(players, tick), tick, [v.slot])
        d = drain(ctx.rx)[90]
        assert Enum.all?(d, &(parse(&1).rels == []))
        record_ids(d)
      end

    assert Enum.sort(Enum.uniq(List.flatten(got))) == Enum.sort(ids)
  end

  test "sess_rx_batch is sess_rx for each entry in order, skipping a busy or inactive session", ctx do
    v = player(ctx, 9201, 100.0, 100.0)
    open(ctx, v, 92)

    for t <- 1..4 do
      assert :ok = ViewNif.sess_events(v.slot, reject_frame(t))
      run(ctx, publish([v], t), t, [v.slot])
    end

    seqs = fn ->
      {_, _, _, q, _} = ViewNif.sess_info(v.slot)
      Enum.map(q, &elem(&1, 0))
    end

    entry = fn slot, ack, rn -> <<slot::16-little, ack::32-little, rn::32-little>> end
    assert seqs.() == [1, 2, 3, 4]
    assert :ok = ViewNif.sess_rx_batch(<<>>)
    # an older ack after a newer one changes nothing; the last recv_next wins
    assert :ok = ViewNif.sess_rx_batch(entry.(v.slot, 3, 2) <> entry.(v.slot, 2, 3) <> entry.(v.slot, 0, 6))
    assert seqs.() == [3, 4]
    assert {6, _, _, _, false} = ViewNif.sess_info(v.slot)
    # a slot that is not open, and a session that a chunk holds: skipped, the rest is applied
    free = ViewNif.slot_alloc(9202)
    assert :ok = ViewNif.sess_hold(v.slot, true)
    assert :ok = ViewNif.sess_rx_batch(entry.(free, 5, 5) <> entry.(v.slot, 99, 9))
    assert :ok = ViewNif.sess_hold(v.slot, false)
    assert seqs.() == [3, 4]
    assert {6, _, _, _, false} = ViewNif.sess_info(v.slot)
    assert :ok = ViewNif.sess_rx_batch(entry.(v.slot, 99, 9))
    assert seqs.() == []
    assert {9, _, _, _, false} = ViewNif.sess_info(v.slot)
    ViewNif.slot_free(free)
    # a torn entry is refused
    assert_raise ArgumentError, fn -> ViewNif.sess_rx_batch(<<1, 2, 3>>) end
  end

  test "the shard's calls answer busy while a chunk holds the session, and lose nothing", ctx do
    v = player(ctx, 9101, 100.0, 100.0)
    open(ctx, v, 91)
    assert :ok = ViewNif.sess_hold(v.slot, true)
    assert :busy = ViewNif.sess_rx(v.slot, 1, 5)
    assert :busy = ViewNif.sess_events(v.slot, reject_frame(1))
    assert :ok = ViewNif.sess_ctl(ctl([v]))
    assert :ok = ViewNif.sess_hold(v.slot, false)
    # the shard says it again
    assert :ok = ViewNif.sess_rx(v.slot, 1, 5)
    assert :ok = ViewNif.sess_events(v.slot, reject_frame(1))
    run(ctx, publish([v], 5), 5, [v.slot])
    assert [%{ack: 5, rels: [{1, _}]}] = drain(ctx.rx)[91] |> Enum.map(&parse/1)
  end

  test "a viewer surveyed again after a skip learns of a player that left at once, not at its next survey",
       ctx do
    # a slot whose surveys fall on ticks 100, 104, 108, 112 ((slot + tick) & 3 == 0)
    v =
      Stream.repeatedly(fn -> player(ctx, 9300, 500.0, 500.0) end)
      |> Enum.find(&(rem(&1.slot, 4) == 0))

    open(ctx, v, 94)
    n = player(ctx, 9301, 590.0, 500.0)
    far = %{n | x: f32(900.0)}

    for t <- 100..108 do
      run(ctx, publish([v, n], t), t, [v.slot])
      _ = drain(ctx.rx)
    end

    # tick 109 (not a survey tick, the last one was 4 ticks ago) is skipped; n has left by then
    assert :ok = ViewNif.sess_hold(v.slot, true)
    assert {0, _, _, _, _, _, _, _, 0, 1, []} = run(ctx, publish([v, far], 109), 109, [v.slot])
    assert :ok = ViewNif.sess_hold(v.slot, false)
    _ = drain(ctx.rx)

    # tick 110 is not a survey tick by the cadence (nor by the gap: 2), but the skip makes it one: the LEAVE comes now
    run(ctx, publish([v, far], 110), 110, [v.slot])

    frames =
      for d <- drain(ctx.rx)[94] || [], {_, body} <- parse(d).rels, f <- frames(body, []), do: f

    assert Enum.any?(frames, &match?(<<0x83, _::binary>>, &1))
  end

  test "a view that fails half way queues nothing: the next call sends each INFO once", ctx do
    v = player(ctx, 9400, 500.0, 500.0)
    n = player(ctx, 9401, 590.0, 500.0)
    info = Wire.info(n.id, "scanfail")
    Snapshot.put_info(n.id, info)
    open(ctx, v, 95)
    good = publish([v, n], 20)

    # the strips of the cell rows a viewer at (500, 500) touches, one at a time junk: for some the scan
    # gets part of the way (the INFO of n is found) before it fails, for others it fails at once
    failed =
      Enum.count([12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6], fn strip ->
        tables = put_elem(good, strip, {<<1>>, <<>>})
        {_, _, _, _, _, _, _, _, errors, _, _} = run(ctx, tables, 20, [v.slot])
        _ = drain(ctx.rx)
        errors == 1
      end)

    assert failed == 11
    res = run(ctx, publish([v, n], 21), 21, [v.slot])
    bodies = for d <- drain(ctx.rx)[95] || [], {_, body} <- parse(d).rels, do: body
    count = for(b <- bodies, do: length(:binary.matches(b, info))) |> Enum.sum()
    assert count == 1, "count #{count} failed #{failed} res #{inspect(res)} info #{inspect(ViewNif.sess_info(v.slot))}"
  end

  test "a junk strip fails every viewer of the chunk, not just the first that reads it", ctx do
    v = player(ctx, 9410, 500.0, 500.0)
    w = player(ctx, 9411, 510.0, 500.0)
    open(ctx, v, 96)
    open(ctx, w, 97)
    good = publish([v, w], 20)

    for strip <- [12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6] do
      tables = put_elem(good, strip, {<<1>>, <<>>})
      {_, _, _, _, _, _, _, _, errors, _, _} = run(ctx, tables, 20, [v.slot, w.slot])
      _ = drain(ctx.rx)
      assert errors == 2, "strip #{strip}"
    end
  end

  test "what it is given is checked", ctx do
    v = player(ctx, 9102, 100.0, 100.0)
    open(ctx, v, 92)
    tables = publish([v], 5)
    ok = slots_bin([v.slot])
    b = ctx.batch

    assert_raise ArgumentError, fn -> ViewNif.sess_run(b, ctx.fd, tables, 5, <<1, 2, 3>>, 0) end
    assert_raise ArgumentError, fn -> ViewNif.sess_run(b, ctx.fd, {}, 5, ok, 0) end
    assert_raise ArgumentError, fn -> ViewNif.sess_run(b, ctx.fd, tables, -1, ok, 0) end
    assert_raise ArgumentError, fn -> ViewNif.sess_run(make_ref(), ctx.fd, tables, 5, ok, 0) end
    assert_raise ArgumentError, fn -> ViewNif.sess_run(b, :x, tables, 5, ok, 0) end
    assert_raise ArgumentError, fn -> ViewNif.sess_events(v.slot, <<5::16-little, 1, 2>>) end
    assert_raise ArgumentError, fn -> ViewNif.sess_events(v.slot, <<5>>) end
    assert_raise ArgumentError, fn -> ViewNif.sess_open(v.slot, v.id, <<1, 2>>, 1, 1) end
    assert_raise ArgumentError, fn -> ViewNif.sess_open(v.slot, 0, ctx.addr, 1, 1) end
    assert_raise ArgumentError, fn -> ViewNif.sess_open(70_000, v.id, ctx.addr, 1, 1) end
    assert_raise ArgumentError, fn -> ViewNif.sess_ctl(<<1, 2, 3>>) end
    assert_raise ArgumentError, fn -> ViewNif.sess_rx(v.slot, -1, 1) end
    assert_raise ArgumentError, fn -> ViewNif.sess_hold(v.slot, :maybe) end
    # a table that is not a table: the viewer's view fails, it is counted, the others go on
    junk =
      List.to_tuple(
        for _ <- 1..16, do: {:binary.copy(<<0::32-little, 5::16-little, 0::48>>, 800), <<>>}
      )

    w = player(ctx, 9103, 105.0, 105.0)
    open(ctx, w, 93)
    _ = publish([v, w], 6)
    # an event waiting for v when its view fails must not be lost with it
    assert :ok = ViewNif.sess_events(v.slot, reject_frame(1))

    assert {_, _, _, _, _, _, _, _, errors, 0, []} =
             ViewNif.sess_run(b, ctx.fd, junk, 6, slots_bin([v.slot, w.slot]), 0)

    assert errors == 2
    # and the next call with good tables sends what is owed
    run(ctx, publish([v, w], 7), 7, [v.slot, w.slot])
    got = drain(ctx.rx)
    assert [%{sid: 92} = d92] = got[92] |> Enum.map(&parse/1)
    assert [%{sid: 93}] = got[93] |> Enum.map(&parse/1)

    assert Enum.any?(d92.rels, fn {_, body} ->
             :binary.match(body, reject_frame(1)) != :nomatch
           end)
  end

  test "a bad strip fails only the viewers whose disc reaches it, and poisons nothing for the next chunk", ctx do
    # v and w are far apart in y, so some strips are reached by one of them only: the chunk decodes
    # the strips lazily and shares them, a strip that does not decode fails each viewer that needs it
    v = player(ctx, 9201, 100.0, 100.0)
    w = player(ctx, 9202, 100.0, 5000.0)
    open(ctx, v, 94)
    open(ctx, w, 95)
    junk = {:binary.copy(<<0::32-little, 5::16-little, 0::48>>, 800), <<>>}

    errors =
      for i <- 0..15 do
        tick = 20 + 2 * i
        good = publish([v, w], tick)
        bad = put_elem(good, i, junk)
        assert {_, _, _, _, _, _, _, _, e, 0, []} = run(ctx, bad, tick, [v.slot, w.slot])
        # the next chunk, with good tables again (a bit later), is whole
        assert {_, _, _, _, _, _, _, _, 0, 0, []} = run(ctx, publish([v, w], tick + 1), tick + 1, [w.slot, v.slot])
        e
      end

    assert Enum.all?(errors, &(&1 in 0..2))
    assert 1 in errors, "no strip was reached by only one of the two viewers: #{inspect(errors)}"
    got = drain(ctx.rx)
    assert length(got[94]) >= 16 and length(got[95]) >= 16
  end

  # ------------------------------------------------------------------ concurrency

  test "chunks on several schedulers while the shard talks to the same sessions", ctx do
    players =
      for i <- 1..120, do: player(ctx, 9200 + i, 200.0 + rem(i, 12) * 20, 200.0 + div(i, 12) * 20)

    # every worker sends to one sink, its own batch; the sink is only read at the end
    {:ok, rx2} = :gen_udp.open(0, [:binary, active: false, recbuf: 1 <<< 26])
    {:ok, port2} = :inet.port(rx2)
    addr = SendNif.sockaddr({@ip, port2})

    for {p, i} <- Enum.with_index(players) do
      assert :ok = ViewNif.sess_open(p.slot, p.id, addr, 9200 + i, 1)
    end

    tables = for tick <- 1..60, into: %{}, do: {tick, publish(players, tick)}
    chunks = Enum.chunk_every(for(p <- players, do: p.slot), 20)

    shard =
      Task.async(fn ->
        for round <- 1..300 do
          for p <- Enum.take(players, 40) do
            ViewNif.sess_rx(p.slot, round, round)
            ViewNif.sess_events(p.slot, reject_frame(round))
          end

          ViewNif.sess_ctl(ctl(players))
        end

        :done
      end)

    workers =
      for c <- chunks do
        Task.async(fn ->
          batch = ViewNif.sess_batch_new(1 <<< 20)

          for tick <- 1..60, reduce: {0, 0} do
            {sent, skipped} ->
              {n, _, 0, _, _, _, _, _, 0, sk, _} =
                ViewNif.sess_run(batch, ctx.fd, tables[tick], tick, slots_bin(c), 0)

              {sent + n, skipped + sk}
          end
        end)
      end

    results = Task.await_many(workers, 60_000)
    assert Task.await(shard, 60_000) == :done
    assert Enum.sum(for {n, _} <- results, do: n) >= 120 * 60
    # the same chunk run by two processes at once: whoever loses a viewer skips it, nothing breaks
    both =
      for _ <- 1..2,
          do:
            Task.async(fn ->
              ViewNif.sess_run(
                ViewNif.sess_batch_new(1 <<< 20),
                ctx.fd,
                tables[60],
                60,
                slots_bin(hd(chunks)),
                0
              )
            end)

    for t <- Task.await_many(both, 30_000), do: assert(elem(t, 8) == 0)
    :gen_udp.close(rx2)
  end
end
