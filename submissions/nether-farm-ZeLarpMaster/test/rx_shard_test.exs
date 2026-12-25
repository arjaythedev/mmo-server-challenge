defmodule NetherFarm.RxShardTest do
  # The receive fast path in real shards (NF_RXC=1, c_src/rx_core.c): one scripted stream of datagrams goes
  # through a world whose shards drain their sockets in Elixir (rxc off) and through one where C handles what
  # it can (rxc on). After every tick the two worlds must agree on what a client can observe and on the state
  # behind it: every session (its next reliable number, inbox, death, player), the native players and
  # sessions, the datagrams drained, and at the end every datagram each client was sent, byte for byte.
  #
  # Nothing waits for a time: a datagram is waited for in the receiving socket's queue (the kernel's count of
  # its bytes), the shards only read at the ticks the test drives, and a client reads until it holds the
  # datagrams of the tick. The shards' random numbers are seeded, so both worlds give the same session ids
  # and spawn points. Not async: the native state is shared.
  use ExUnit.Case, async: false

  alias NetherFarm.{Config, Farm, FarmNet, Movement, Session, Shard, Snapshot, ViewNif, Wire}

  # the shard the clients talk to
  @s 2
  @ip {127, 0, 0, 1}

  # ------------------------------------------------------------------ a world, its clients

  defp start(rxc?) do
    for slot <- 0..63, do: ViewNif.sess_close(slot)
    ViewNif.reset()
    world = FarmNet.start_world(mode: if(rxc?, do: :rxc, else: :drain))

    for i <- 0..(Config.shards() - 1) do
      :sys.replace_state(Shard.name(i), fn st ->
        :rand.seed(:exsss, {i + 1, 22, 333})
        %{st | secret: <<i, 0::size(15 * 8)>>}
      end)
    end

    for i <- 0..(Farm.Stripe.count() - 1) do
      :sys.replace_state(Farm.Stripe.name(i), fn st ->
        :rand.seed(:exsss, {i + 1, 44, 555})
        st
      end)
    end

    st = :sys.get_state(Shard.name(@s))
    assert st.rxc == rxc? and st.rx != nil and st.rxslow == []

    %{
      world: world,
      rxc: rxc?,
      sock: st.sock,
      port: Map.fetch!(world.ports, @s),
      clients: %{},
      obs: [],
      handled: %{},
      labels: %{}
    }
  end

  defp stop do
    for i <- 0..(Config.shards() - 1), do: stop_supervised!({:shard, i})
    for i <- 0..(Farm.Stripe.count() - 1), do: stop_supervised!({:stripe, i})
    stop_supervised!(NetherFarm.Pool)
    stop_supervised!(NetherFarm.Chat)
    stop_supervised!(NetherFarm.Announce)
    stop_supervised!(Snapshot)
  end

  defp client(run, name) do
    {:ok, sock} = :gen_udp.open(0, [:binary, active: false, ip: @ip, recbuf: 4_000_000])
    {:ok, port} = :inet.port(sock)

    c = %{
      name: name,
      sock: sock,
      addr: {@ip, port},
      sid: nil,
      cookie: nil,
      recv_next: 1,
      ooo: %{},
      log: []
    }

    put_in(run.clients[name], c)
  end

  # the bytes the kernel holds for the socket's queued datagrams (SO_MEMINFO's rmem_alloc): it grows with every one
  defp queued(sock) do
    {:ok, [{_, <<rmem::32-native, _::binary>>}]} = :inet.getopts(sock, [{:raw, 1, 55, 36}])
    rmem
  end

  defp wait_until(fun, n \\ 5000) do
    cond do
      fun.() -> :ok
      n == 0 -> flunk("a datagram never reached the shard's socket")
      true -> Process.sleep(1) && wait_until(fun, n - 1)
    end
  end

  # one datagram from the client `name` (or from any socket) to the shard, waited for in the shard's queue
  defp say(run, name, dgram) when is_atom(name), do: say(run, run.clients[name].sock, dgram)

  defp say(run, sock, dgram) do
    before = queued(run.sock)
    :ok = :gen_udp.send(sock, @ip, run.port, dgram)
    wait_until(fn -> queued(run.sock) > before end)
    run
  end

  # a DATA datagram of the client: it acks what the client has received
  defp data(run, name, rels, opts \\ []) do
    c = run.clients[name]
    sid = Keyword.get(opts, :sid, c.sid)

    body =
      for {seq, b} <- rels, into: <<>>, do: <<seq::32-little, byte_size(b)::16-little, b::binary>>

    <<5, sid::32-little, c.recv_next::32-little, 0::32, 0::32, 0, 1, length(rels)::16-little,
      body::binary, Keyword.get(opts, :tail, <<>>)::binary>>
  end

  defp rel(run, name, seq, frame, opts \\ []),
    do: say(run, name, data(run, name, [{seq, frame}], opts))

  defp move(run, name, seq, mseq, dx, dy, opts \\ []),
    do: rel(run, name, seq, Wire.move_frame(mseq, dx, dy), opts)

  defp ack(run, name, opts \\ []), do: say(run, name, data(run, name, [], opts))

  # ------------------------------------------------------------------ a tick, and what is seen after it

  defp barrier(_phase, _t, 0), do: :ok

  defp barrier(phase, t, n) do
    receive do
      {:done, ^phase, _idx, ^t, _} -> barrier(phase, t, n - 1)
    after
      5000 -> flunk("a shard missed phase #{phase} of tick #{t}")
    end
  end

  # One whole tick, as the coordinator runs it (FarmNet.tick/3's steps). `mid` runs between the phases: what it
  # sends is found by the drain at the end of the shard's phase 2.
  defp tick(run, label \\ nil, mid \\ nil) do
    FarmNet.sync()
    t = Farm.Clock.now() + 1
    Farm.Clock.set(t)

    if ViewNif.farm_count() > 0,
      do: for(i <- 0..(Farm.Stripe.count() - 1), do: send(Farm.Stripe.name(i), {:due, 0}))

    Snapshot.clear()
    {hx, hy} = run.world.hotspot
    pids = for name <- Shard.names(), do: Process.whereis(name)
    for pid <- pids, do: send(pid, {:phase1, t, hx, hy, self()})
    barrier(1, t, length(pids))
    run = if mid, do: mid.(run), else: run
    for pid <- pids, do: send(pid, {:build, t, self()})

    tables =
      for _ <- pids, reduce: %{} do
        acc ->
          receive do
            {:done, :build, idx, ^t, blob} -> Map.put(acc, idx, blob)
          after
            5000 -> flunk("a shard missed the build of tick #{t}")
          end
      end

    tables = for(i <- 0..(map_size(tables) - 1), do: Map.fetch!(tables, i)) |> List.to_tuple()
    for pid <- pids, do: send(pid, {:phase2, t, self(), tables})
    barrier(2, t, length(pids))
    FarmNet.sync()
    observe(run, t, label)
  end

  defp ticks(run, n), do: Enum.reduce(1..n, run, fn _, run -> tick(run) end)

  defp observe(run, t, label) do
    st = :sys.get_state(Shard.name(@s))
    names = for {name, c} <- run.clients, into: %{}, do: {c.addr, name}
    order = Enum.sort(Map.keys(run.clients))

    sessions =
      for name <- order, do: {name, session_obs(Map.get(st.sessions, run.clients[name].addr), t)}

    shard = %{
      sessions: map_size(st.sessions),
      pending: st.pending |> Map.keys() |> Enum.map(&Map.get(names, &1, :other)) |> Enum.sort(),
      live: st.live,
      slots:
        st.slots
        |> Enum.map(fn {slot, addr} -> {slot, Map.get(names, addr, :other)} end)
        |> Enum.sort()
    }

    drained = :atomics.exchange(st.rx, 1, 0)
    handled = :atomics.exchange(st.rx, 3, 0)
    if not run.rxc, do: assert(handled == 0)

    # (rxc) whoever holds a lane, the shard's list of the sessions to hand back to C is empty after a tick unless
    # a session keeps messages out of order
    # (the random stream also sends between the phases, and what the drain at the end of phase 2 declined waits there too)
    if run.rxc and not Map.get(run, :loose, false),
      do: assert(Enum.all?(st.rxslow, fn addr -> match?(%{ooo: o} when map_size(o) > 0, st.sessions[addr]) end))

    clients =
      for {name, c} <- run.clients, into: %{} do
        joined? = match?(%Session{player: %{}}, Map.get(st.sessions, c.addr))
        {name, read(c, if(joined?, do: t))}
      end

    key = label || t

    %{
      run
      | clients: clients,
        obs: [{t, label, sessions, shard, drained} | run.obs],
        handled: Map.put(run.handled, key, handled),
        labels: Map.put(run.labels, key, t)
    }
  end

  # A session as both worlds must see it. Two things are C's in the rxc world and are read there:
  #   - the next reliable number, while C holds the lane (the session's own is then as old as the last hand-over)
  #   - a MOVE that C handled is the native player's at once, where Elixir's waits in the inbox for the next
  #     phase 1: so the direction and move_seq compared are those the next phase 1 will start from, and the
  #     inbox is compared without its MOVEs
  defp session_obs(nil, _t), do: nil

  defp session_obs(%Session{} = s, t) do
    slot = s.player && s.player.slot
    rx = if slot, do: ViewNif.rx_peek(slot), else: :off

    recv_next =
      case rx do
        {rn, _, false, _} -> rn
        _ -> s.recv_next
      end

    native =
      if slot do
        {x, y, dx, dy, layer, move_seq, rec, fresh, rec_tick} = ViewNif.p1_peek(slot, t)

        {dx, dy, move_seq} =
          case Enum.find(s.inbox, &match?({:move, _, _, _}, &1)) do
            {:move, mseq, mx, my} ->
              {ux, uy} = Movement.unit_dir(mx, my)
              {ux, uy, mseq}

            nil ->
              {dx, dy, move_seq}
          end

        %{
          pos: {x, y},
          dir: {dx, dy},
          move_seq: move_seq,
          layer: layer,
          rec: rec,
          fresh: fresh,
          rec_tick: rec_tick,
          sess: ViewNif.sess_info(slot)
        }
      end

    %{
      id: s.id,
      nonce: s.nonce,
      recv_next: recv_next,
      inbox: Enum.reject(s.inbox, &match?({:move, _, _, _}, &1)),
      ooo: s.ooo,
      dead: s.dead,
      events: s.events,
      player: s.player,
      native: native
    }
  end

  # ---- the client's side: read what was sent, keep the reliable lane's number for the acks

  # everything waiting in the socket; a joined client first waits for every datagram of tick `t`
  defp read(c, t) do
    c = if t, do: read_tick(c, t, 0, nil), else: c
    read_rest(c, 0)
  end

  defp read_tick(c, _t, got, nseg) when got == nseg, do: c

  defp read_tick(c, t, got, nseg) do
    case :gen_udp.recv(c.sock, 0, 3000) do
      {:ok, {_, _, <<5, _::32, _::32, ^t::32-little, _::32, _seg, n, _::binary>> = d}} ->
        read_tick(ingest(c, d), t, got + 1, nseg || n)

      {:ok, {_, _, d}} ->
        read_tick(ingest(c, d), t, got, nseg)

      {:error, :timeout} ->
        flunk("#{c.name} never got its datagrams of tick #{t}")
    end
  end

  defp read_rest(c, timeout) do
    case :gen_udp.recv(c.sock, 0, timeout) do
      {:ok, {_, _, d}} -> read_rest(ingest(c, d), timeout)
      {:error, :timeout} -> c
    end
  end

  # the log holds every datagram as it came, but a CHALLENGE without its cookie (made of the client's port and the time)
  defp ingest(c, <<2, nonce::64-little, cookie::64-little>>),
    do: %{c | cookie: cookie, log: [{:challenge, nonce} | c.log]}

  defp ingest(c, <<4, _nonce::64-little, sid::32-little>> = d),
    do: %{c | sid: sid, recv_next: 1, ooo: %{}, log: [d | c.log]}

  defp ingest(
         c,
         <<5, _sid::32, _ack::32, _tick::32, _rn::32, _seg, _nseg, nrel::16-little, rest::binary>> =
           d
       ) do
    c =
      Enum.reduce(take_rels(rest, nrel), c, fn {seq, _body}, c ->
        if seq >= c.recv_next, do: %{c | ooo: Map.put(c.ooo, seq, true)}, else: c
      end)

    %{advance(c) | log: [d | c.log]}
  end

  defp ingest(c, d), do: %{c | log: [d | c.log]}

  defp advance(c) do
    case Map.pop(c.ooo, c.recv_next) do
      {nil, _} -> c
      {_, ooo} -> advance(%{c | ooo: ooo, recv_next: c.recv_next + 1})
    end
  end

  defp take_rels(_rest, 0), do: []

  defp take_rels(<<seq::32-little, len::16-little, body::binary-size(len), rest::binary>>, n),
    do: [{seq, body} | take_rels(rest, n - 1)]

  # wait (reading) until the client holds an answer of the handshake
  defp await(run, name, field) do
    c = run.clients[name]

    if Map.fetch!(c, field) do
      run
    else
      case :gen_udp.recv(c.sock, 0, 3000) do
        {:ok, {_, _, d}} -> await(put_in(run.clients[name], ingest(c, d)), name, field)
        {:error, :timeout} -> flunk("#{name} never got its #{field}")
      end
    end
  end

  defp frames(<<>>), do: []
  # zero padding ends a datagram
  defp frames(<<0, _::binary>> = b) when b == <<0>> or binary_part(b, 0, 2) == <<0, 0>>, do: []

  defp frames(<<len::16-little, op, payload::binary-size(len - 1), rest::binary>>),
    do: [{op, payload} | frames(rest)]

  # the frames of the datagrams the client was sent (reliable ones as often as they were sent)
  defp frames_of(c) do
    for <<5, _::size(18 * 8), nrel::16-little, rest::binary>> <- Enum.reverse(c.log) do
      rels = take_rels(rest, nrel)
      used = Enum.sum(for {_, b} <- rels, do: 6 + byte_size(b))

      Enum.flat_map(rels, fn {_, b} -> frames(b) end) ++
        frames(binary_part(rest, used, byte_size(rest) - used))
    end
    |> List.flatten()
  end

  defp session(name, run),
    do: Map.get(:sys.get_state(Shard.name(@s)).sessions, run.clients[name].addr)

  defp slot_of(name, run), do: session(name, run).player.slot

  # the handshake of the clients `names` up to the joined player: three ticks (HELLO, CONNECT, the HELLO message)
  defp join(run, names, nonce0) do
    nonces = names |> Enum.with_index(nonce0) |> Map.new()

    run =
      Enum.reduce(names, run, fn n, run ->
        say(run, n, <<1, nonces[n]::64-little, 0::size(23 * 8)>>)
      end)

    run = tick(run)
    run = Enum.reduce(names, run, fn n, run -> await(run, n, :cookie) end)

    run =
      Enum.reduce(names, run, fn n, run ->
        say(run, n, <<3, nonces[n]::64-little, run.clients[n].cookie::64-little>>)
      end)

    run = tick(run)
    run = Enum.reduce(names, run, fn n, run -> await(run, n, :sid) end)

    run =
      Enum.reduce(names, run, fn n, run -> rel(run, n, 1, Wire.hello_frame(Atom.to_string(n))) end)

    tick(run)
  end

  # every session of the shard has been silent for 6 s. (rxc) C's own time of a session goes back by an ack
  # datagram of the past, fed in the shard's process: nothing else of the session changes
  defp age(run, names) do
    :sys.replace_state(Shard.name(@s), fn st ->
      if st.rxc do
        now = System.monotonic_time(:millisecond)

        blob =
          for n <- names, c = run.clients[n], {{a, b, cc, d}, port} = c.addr, into: <<>> do
            dgram = <<5, c.sid::32-little, 0::32, 0::32, 0::32, 0, 1, 0::16>>
            <<a, b, cc, d, port::16, byte_size(dgram)::16-little, dgram::binary>>
          end

        {codes, <<>>} = ViewNif.rx_feed(@s, now - 6000, blob)
        ^codes = :binary.copy(<<1>>, length(names))
      end

      %{
        st
        | sessions: Map.new(st.sessions, fn {a, s} -> {a, %{s | last_rx: s.last_rx - 6000}} end)
      }
    end)

    run
  end

  # ------------------------------------------------------------------ the stream

  defp script(run) do
    run = Enum.reduce([:a, :b, :c, :d, :e, :f], run, &client(&2, &1))
    {:ok, stranger} = :gen_udp.open(0, [:binary, active: false, ip: @ip])

    # the handshake; a HELLO said twice, a CONNECT with a wrong cookie
    run = say(run, :a, <<1, 1000::64-little, 0::size(23 * 8)>>)
    run = say(run, stranger, <<3, 5::64-little, 6::64-little>>)
    run = join(run, [:a, :b, :c, :d, :e, :f], 1000)
    for n <- [:a, :b, :c, :d, :e, :f], do: assert(session(n, run).player != nil)
    run = tick(run)

    # t4: a MOVE, an ack, a USE, a LAYER the open map refuses
    run =
      run
      |> move(:a, 2, 10, 1.0, 0.0)
      |> ack(:b)
      |> rel(:c, 2, Wire.use_frame(5))
      |> rel(:d, 2, Wire.layer_frame(6, 1))

    run = tick(run, :t4)

    # t5: two MOVEs of one client, a MOVE after a USE (the lane is C's again), a farming message then a MOVE, an ack with a tail
    run =
      run
      |> move(:a, 3, 11, 0.0, 1.0)
      |> move(:a, 4, 12, -1.0, -1.0)
      |> move(:c, 3, 20, 0.5, 0.25)
      |> rel(:d, 3, Wire.plant_frame(3, 4, 1))
      |> move(:d, 4, 30, 0.0, -1.0)
      |> ack(:e, tail: <<7, 7, 7>>)

    run = tick(run, :t5)

    # t6: MOVE, USE, MOVE of one client in one drain; a MOVE that came before its predecessor; a MOVE with an unreliable tail
    run =
      run
      |> move(:a, 5, 13, 1.0, 1.0)
      |> rel(:a, 6, Wire.use_frame(14))
      |> move(:a, 7, 15, 0.0, 1.0)
      |> move(:b, 3, 41, 0.0, 1.0)
      |> move(:f, 2, 50, 1.0, 0.0, tail: <<1, 2, 3>>)

    run = tick(run, :t6)

    # t7: a duplicate; then, between the phases, a MOVE (the drain at the end of phase 2 has it; the next phase 1 applies it)
    run = move(run, :a, 7, 15, 0.0, 1.0)
    run = tick(run, :t7, fn run -> move(run, :a, 8, 16, -1.0, 0.0) end)
    assert session(:b, run).ooo != %{}

    # t8: the missing one comes: both are delivered, in order
    run = move(run, :b, 2, 40, 1.0, 0.0)
    run = tick(run, :t8)
    assert session(:b, run).ooo == %{}

    # t9: a MOVE after the gap closed; two reliable messages in one datagram; a DATA cut before its header's end,
    # and one cut inside its reliable message (both ignored)
    run =
      run
      |> move(:b, 4, 42, -1.0, 0.0)
      |> say(
        :a,
        data(run, :a, [{9, Wire.move_frame(17, 0.0, -1.0)}, {10, Wire.move_frame(18, 1.0, 0.0)}])
      )
      |> say(:e, binary_part(data(run, :e, []), 0, 20))
      |> say(:e, binary_part(data(run, :e, [{2, Wire.move_frame(60, 1.0, 0.0)}]), 0, 35))

    run = tick(run, :t9)

    # t10: a MOVE after the ignored datagram; a's session id from another address; another session id from a's address
    run =
      run
      |> move(:e, 2, 61, 0.0, 1.0)
      |> say(stranger, data(run, :a, [{11, Wire.move_frame(19, 0.0, 1.0)}]))
      |> move(:a, 11, 19, 0.0, 1.0, sid: Bitwise.bxor(run.clients.a.sid, 1))
      |> move(:a, 11, 21, 1.0, 0.0)

    run = tick(run, :t10)

    # t11: a NaN direction and an unknown opcode: both sessions die of it
    nan = <<13::16-little, 0x02, 22::32-little, 0x7FC00000::32-little, 0::32>>
    run = run |> rel(:c, 4, nan) |> rel(:f, 3, <<1::16-little, 0x55>>)
    run = tick(run, :t11)
    assert session(:c, run) == nil and session(:f, run) == nil

    # t12: a datagram of the dead session; d's MOVE, and d starts a new connection from the same address
    old_d = run.clients.d
    run = run |> move(:c, 5, 23, 1.0, 0.0) |> move(:d, 5, 31, 1.0, 0.0)
    run = put_in(run.clients.d.cookie, nil)
    run = say(run, :d, <<1, 7777::64-little, 0::size(23 * 8)>>)
    run = tick(run, :t12)
    run = await(run, :d, :cookie)

    # t13: a MOVE of the old session, the CONNECT that replaces it, one more MOVE of the old session
    run = move(run, :d, 6, 32, 0.0, 1.0)
    run = say(run, :d, <<3, 7777::64-little, run.clients.d.cookie::64-little>>)
    run = move(run, :d, 7, 33, 1.0, 1.0)
    run = put_in(run.clients.d.sid, nil)
    run = tick(run, :t13)
    run = await(run, :d, :sid)
    assert run.clients.d.sid != old_d.sid and session(:d, run).player == nil

    # t14, t15: the new session joins and walks; the old session id means nothing now
    run = rel(run, :d, 1, Wire.hello_frame("d2"))
    run = tick(run, :t14)
    assert session(:d, run).player != nil
    run = run |> move(:d, 2, 34, -1.0, 0.0) |> ack(:d, sid: old_d.sid)
    run = tick(run, :t15)

    # t16: a BYE with another session id; t17: a MOVE, the BYE, one more MOVE
    run = say(run, :b, <<6, Bitwise.bxor(run.clients.b.sid, 1)::32-little>>)
    run = tick(run, :t16)
    assert session(:b, run) != nil
    run = move(run, :b, 5, 43, 0.0, 1.0)
    run = say(run, :b, <<6, run.clients.b.sid::32-little>>)
    run = move(run, :b, 6, 44, 1.0, 0.0)
    run = tick(run, :t17)
    assert session(:b, run) == nil

    # the idle timeout: everyone has been silent for 6 s; a acks, d walks, e says nothing. The scan (every 20
    # ticks) drops e and only e
    run = age(run, [:a, :d, :e])
    run = run |> ack(:a) |> move(:d, 3, 35, 0.0, -1.0)
    run = tick(run, :idle)
    to_scan = 20 - rem(Farm.Clock.now() + @s, 20)
    run = ticks(run, to_scan)
    assert session(:e, run) == nil and session(:a, run) != nil and session(:d, run) != nil

    # slot reuse: after the quarantine (200 ticks) a new client gets the slot of a dead one (a keeps talking:
    # the test's ticks are fast, but 5 real seconds must never look like silence: every 15 ticks)
    freed =
      for {_, _, sessions, _, _} <- run.obs,
          {_, %{player: %{slot: slot}}} <- sessions,
          uniq: true,
          do: slot

    run = Enum.reduce(1..15, run, fn _, run -> run |> ack(:a) |> ack(:d) |> ticks(15) end)
    run = client(run, :g)
    run = join(run, [:g], 2000)
    g_slot = slot_of(:g, run)
    assert g_slot in freed and g_slot not in [slot_of(:a, run), slot_of(:d, run)]
    # the slot's old owner speaks again with the NEW owner's next reliable number (g said HELLO as 1: 2), so only
    # the address and the session id keep it from moving g; and the new one walks
    old =
      Enum.find([:c, :f, :b, :e], fn n ->
        Enum.any?(run.obs, fn {_, _, ss, _, _} -> match?(%{player: %{slot: ^g_slot}}, ss[n]) end)
      end)

    run =
      run |> move(old, 2, 70, 1.0, 0.0) |> move(:g, 2, 80, 0.0, 1.0) |> move(:a, 12, 24, 1.0, 1.0)

    run = tick(run, :reuse)
    run = run |> ack(:g) |> ack(:a) |> ack(:d)
    run = ticks(run, 3)

    # what is still on its way to a client (a BYE to one that was dropped)
    clients = Map.new(run.clients, fn {n, c} -> {n, read_rest(c, 50)} end)
    :gen_udp.close(stranger)
    for {_, c} <- clients, do: :gen_udp.close(c.sock)
    %{run | clients: clients}
  end

  test "the same stream with the fast path off and on: every tick's state and every datagram sent are the same" do
    off = script(start(false))
    stop()
    on = script(start(true))

    # tick by tick
    assert length(off.obs) == length(on.obs)

    compare_obs(off.obs, on.obs)

    # every datagram each client was sent, in order, byte for byte
    for {name, c} <- off.clients do
      assert length(c.log) == length(on.clients[name].log),
             "#{name}: #{length(c.log)} datagrams with the fast path off, #{length(on.clients[name].log)} with it on"

      assert c.log == on.clients[name].log, "the datagrams sent to #{name}"
      assert c.recv_next == on.clients[name].recv_next
    end

    # the stream did what it was written for (seen in the off world, so in both)
    logs = Map.new(off.clients, fn {n, c} -> {n, frames_of(c)} end)
    byes = fn n -> Enum.count(off.clients[n].log, &match?(<<6, _::32>>, &1)) end

    # dropped with a BYE: the malformed ones and the idle one; not the one that said BYE itself, not the replaced one
    assert {byes.(:c), byes.(:f), byes.(:e), byes.(:b), byes.(:a), byes.(:d), byes.(:g)} ==
             {1, 1, 1, 0, 0, 0, 0}

    # the refused LAYER got its REJECT, the USE its RESULT, and TICK_END acknowledged the last MOVE of each walker
    assert Enum.any?(logs.d, &match?({0x88, <<0x04, _>>}, &1))
    assert Enum.any?(logs.c, &match?({0x85, <<5::32-little, _::binary>>}, &1))

    last_move = fn n ->
      logs[n]
      |> Enum.filter(&match?({0x87, _}, &1))
      |> List.last()
      |> elem(1)
      |> FarmNet.tick_end()
      |> Map.fetch!(:move_seq)
    end

    assert {last_move.(:a), last_move.(:d), last_move.(:g), last_move.(:e), last_move.(:b)} ==
             {24, 35, 80, 61, 42}

    # the wrong session id, the stranger and the NaN never moved anyone: 19, 22, 23 and 70 are nobody's move_seq
    seqs = for {_, l} <- logs, {0x87, p} <- l, uniq: true, do: FarmNet.tick_end(p).move_seq
    assert Enum.all?([19, 22, 23, 70], &(&1 not in seqs))

    # and C really took what it should (the fast path's count per tick; nothing at all in the off world)
    assert Enum.all?(off.handled, fn {_, n} -> n == 0 end)
    h = on.handled

    assert {h.t4, h.t5, h.t6, h.t7, h.t8, h.t9, h.t10, h.t11, h.t12, h.t13, h.t14, h.t15, h.t16,
            h.t17, h.idle, h.reuse} ==
             {2, 4, 2, 1, 0, 1, 2, 0, 1, 2, 0, 1, 0, 2, 2, 2}
  end

  # the two worlds' observations, tick by tick (oldest first once reversed)
  defp compare_obs(obs_off, obs_on) do
    assert length(obs_off) == length(obs_on)

    for {{t, label, s_off, shard_off, n_off}, {t2, label2, s_on, shard_on, n_on}} <-
          Enum.zip(Enum.reverse(obs_off), Enum.reverse(obs_on)) do
      assert {t, label} == {t2, label2}
      assert length(s_off) == length(s_on)

      for {{name, a}, {name2, b}} <- Enum.zip(s_off, s_on) do
        assert name == name2
        assert a == b, "tick #{t} (#{label}), session #{name}:\noff #{inspect(a)}\non  #{inspect(b)}"
      end

      assert shard_off == shard_on, "tick #{t} (#{label}), shard:\noff #{inspect(shard_off)}\non  #{inspect(shard_on)}"
      assert n_off == n_on, "tick #{t} (#{label}): datagrams drained"
    end
  end

  # ------------------------------------------------------------------ a seeded random stream
  #
  # The same differential with a random stream: N clients, a few hundred ticks. Each tick every client draws what
  # it does (a MOVE, an ack, a USE, LAYER, a duplicate of an earlier datagram, two messages in swapped order,
  # a bundle of several, a BYE, a message that kills the session, a reconnect with a new nonce, silence), each
  # before phase 1 or between the phases. The stream is made first, from the seed alone, so both worlds get the
  # same one. One thing is kept out of it: a USE rolls the shard's random numbers, and which session is run first
  # in a tick (so which one gets which roll) depends on when its first message arrived, and C taking a MOVE changes
  # that: harmless, but it would make the two worlds differ. So at most one client a tick sends a USE (before phase 1), and none in a tick where a client says its HELLO message (a join draws a spawn point too). Likewise one death at most (BYE or a message that kills), and none with a join: the order the shard visits them in decides the order of its player list.
  # RXFUZZ_SEED=3 (or 3,4,5) replays seeds; RXFUZZ_CLIENTS and RXFUZZ_TICKS change its size;
  # RXFUZZ_SELF=1 compares the world with the fast path off against itself (the stream's own determinism).

  @fuzz_seeds System.get_env("RXFUZZ_SEED", "3,17,91")
              |> String.split(",", trim: true)
              |> Enum.map(&String.to_integer(String.trim(&1)))
  @fuzz_clients String.to_integer(System.get_env("RXFUZZ_CLIENTS", "10"))
  @fuzz_ticks String.to_integer(System.get_env("RXFUZZ_TICKS", "150"))

  # [{weight, kind}]
  @fuzz_kinds [
    move: 30,
    ack: 12,
    use: 6,
    layer: 3,
    plant: 3,
    dup: 8,
    swap: 6,
    bundle: 6,
    silence: 10,
    bye: 2,
    kill: 1,
    reconnect: 2,
    ghost: 3
  ]
  @fuzz_after_death [:move, :ack, :dup, :silence, :ghost]

  defp pick(weighted) do
    total = weighted |> Keyword.values() |> Enum.sum()
    pick(weighted, :rand.uniform(total))
  end

  defp pick([{kind, w} | rest], n), do: if(n <= w, do: kind, else: pick(rest, n - w))

  defp fuzz_dir, do: (:rand.uniform(5) - 3) * 0.5

  defp fuzz_plan(seed, names, nticks) do
    :rand.seed(:exsss, {seed, 7, 11})

    clients =
      Map.new(names, fn n ->
        {n, %{st: :joined, seq: 2, mseq: 1, last: [], quiet: 0, cool: 0, oseq: 2, nonce: nil, use?: false, die?: false, ghost?: false}}
      end)

    {plan, _, _} =
      Enum.reduce(1..nticks, {[], clients, 5000}, fn _, {acc, clients, nonce} ->
        greeting? = Enum.any?(clients, fn {_, c} -> c.st == :greet end)

        tick0 = %{
          pre: [],
          mid: [],
          post: [],
          use_for: if(greeting?, do: nil, else: Enum.random(names)),
          die_for: if(greeting?, do: nil, else: Enum.random(names))
        }

        {tick, clients, nonce} =
          Enum.reduce(Enum.shuffle(names), {tick0, clients, nonce}, fn n,
                                                                                               {tick, clients, nonce} ->
            {tick, c, nonce} = fuzz_client(n, clients[n], tick, nonce)
            {tick, Map.put(clients, n, c), nonce}
          end)

        {[%{tick | pre: Enum.reverse(tick.pre), mid: Enum.reverse(tick.mid), post: Enum.reverse(tick.post)} | acc],
         clients, nonce}
      end)

    Enum.reverse(plan)
  end

  defp add(tick, where, actions), do: Map.update!(tick, where, &(Enum.reverse(actions) ++ &1))

  # a client gone: waits two ticks, then maybe greets again
  defp fuzz_client(_n, %{st: :gone, cool: cool} = c, tick, nonce) when cool > 0,
    do: {tick, %{c | cool: cool - 1}, nonce}

  defp fuzz_client(n, %{st: :gone} = c, tick, nonce) do
    if :rand.uniform() < 0.5, do: fuzz_hello(n, c, tick, nonce), else: {tick, c, nonce}
  end

  # the answer to HELLO is in: CONNECT (the old session, if it is alive, is still talked to)
  defp fuzz_client(n, %{st: :connect} = c, tick, nonce) do
    tick = add(tick, :pre, [{:connect, n, c.nonce}])
    tick = if :rand.uniform() < 0.5, do: add(tick, pick_where(), fuzz_stale(n, c) |> elem(0)), else: tick
    {add(tick, :post, [{:await, n, :sid}]), %{c | st: :greet}, nonce}
  end

  defp fuzz_client(n, %{st: :greet} = c, tick, nonce) do
    tick = add(tick, :pre, [{:hello_msg, n}])
    {tick, %{c | st: :joined, seq: 2, quiet: 0, last: []}, nonce}
  end

  defp fuzz_client(n, %{st: :joined} = c, tick, nonce) do
    count = Enum.random([0, 1, 1, 1, 1, 1, 2, 2, 2, 3])
    c = Map.merge(c, %{use?: tick.use_for == n, die?: tick.die_for == n})
    {tick, c, nonce, dying?} = fuzz_actions(n, c, tick, nonce, count, false)

    cond do
      c.st != :joined ->
        {tick, c, nonce}

      dying? ->
        {tick, %{c | st: :gone, cool: 2}, nonce}

      true ->
        # silent for long: an ack, so the test's own pace (tick after tick in a few seconds) is never idleness
        {tick, c} =
          if c.quiet >= 8,
            do: {add(tick, :pre, [{:ack, n}]), %{c | quiet: 0}},
            else: {tick, c}

        {tick, c, nonce}
    end
  end

  defp fuzz_hello(n, c, tick, nonce) do
    tick = add(tick, :pre, [{:hello, n, nonce}])
    tick = add(tick, :post, [{:await, n, :cookie}])
    {tick, %{c | st: :connect, nonce: nonce, oseq: c.seq, ghost?: true}, nonce + 1}
  end

  defp pick_where, do: if(:rand.uniform() < 0.3, do: :mid, else: :pre)

  # an action of the old session while a new one is made
  defp fuzz_stale(n, c) do
    if :rand.uniform() < 0.5,
      do: {[{:stale_move, n, c.oseq, 900 + c.oseq, fuzz_dir(), fuzz_dir()}], %{c | oseq: c.oseq + 1}},
      else: {[{:stale_ack, n}], c}
  end

  defp fuzz_actions(_n, c, tick, nonce, 0, dying?), do: {tick, %{c | quiet: c.quiet + 1}, nonce, dying?} |> quiet_if_acted()

  defp fuzz_actions(n, c, tick, nonce, count, dying?) do
    kind = pick(@fuzz_kinds)
    kind = if dying? and kind not in @fuzz_after_death, do: :silence, else: kind
    kind = if kind == :use and not c.use?, do: :move, else: kind
    kind = if kind == :ghost and not c.ghost?, do: :silence, else: kind
    kind = if kind in [:bye, :kill] and not c.die?, do: :silence, else: kind
    where = if c.use? and kind in [:use, :bundle], do: :pre, else: pick_where()
    c = %{c | quiet: if(kind == :silence, do: c.quiet, else: 0)}
    acted = c

    case kind do
      :reconnect ->
        {tick, c, nonce} = fuzz_hello(n, c, tick, nonce)
        {tick, c, nonce, dying?}

      _ ->
        {actions, c, dying?} = fuzz_one(kind, n, acted, dying?)
        fuzz_actions(n, c, add(tick, where, actions), nonce, count - 1, dying?)
    end
  end

  defp quiet_if_acted(r), do: r

  defp fuzz_one(:silence, _n, c, dying?), do: {[], c, dying?}
  defp fuzz_one(:ack, n, c, dying?), do: {[{:ack, n}], c, dying?}

  defp fuzz_one(:move, n, c, dying?) do
    a = {:move, n, c.seq, c.mseq, fuzz_dir(), fuzz_dir()}
    f = Wire.move_frame(c.mseq, elem(a, 4), elem(a, 5))
    {[a], sent(c, [{c.seq, f}], 1, 1), dying?}
  end

  defp fuzz_one(:use, n, c, dying?), do: fuzz_rel(n, c, Wire.use_frame(:rand.uniform(99)), dying?)
  defp fuzz_one(:layer, n, c, dying?), do: fuzz_rel(n, c, Wire.layer_frame(:rand.uniform(99), :rand.uniform(2) - 1), dying?)
  defp fuzz_one(:plant, n, c, dying?), do: fuzz_rel(n, c, Wire.plant_frame(:rand.uniform(6), :rand.uniform(6), 1), dying?)

  defp fuzz_one(:dup, n, c, dying?) do
    case c.last do
      [] -> {[], c, dying?}
      last -> {[{:bundle, n, [Enum.random(last)]}], c, dying?}
    end
  end

  # the message of seq + 1 first, then seq's
  defp fuzz_one(:swap, n, c, dying?) do
    f0 = Wire.move_frame(c.mseq, fuzz_dir(), fuzz_dir())
    f1 = Wire.move_frame(c.mseq + 1, fuzz_dir(), fuzz_dir())
    {[{:rel, n, c.seq + 1, f1}, {:rel, n, c.seq, f0}], sent(c, [{c.seq, f0}, {c.seq + 1, f1}], 2, 2), dying?}
  end

  defp fuzz_one(:bundle, n, c, dying?) do
    k = Enum.random([2, 2, 3])

    rels =
      for i <- 0..(k - 1) do
        f =
          if :rand.uniform() < 0.6 or not c.use?,
            do: Wire.move_frame(c.mseq + i, fuzz_dir(), fuzz_dir()),
            else: Wire.use_frame(:rand.uniform(99))

        {c.seq + i, f}
      end

    {[{:bundle, n, rels}], sent(c, rels, k, k), dying?}
  end

  # a datagram of an earlier session of this client, numbered as the current session expects its next one
  defp fuzz_one(:ghost, n, c, dying?),
    do: {[{:ghost, n, c.seq, 900 + c.seq, fuzz_dir(), fuzz_dir()}], c, dying?}

  defp fuzz_one(:bye, n, c, _dying?), do: {[{:bye, n}], c, true}

  defp fuzz_one(:kill, n, c, _dying?) do
    frame =
      Enum.random([
        <<13::16-little, 0x02, c.mseq::32-little, 0x7FC00000::32-little, 0::32>>,
        <<1::16-little, 0x55>>
      ])

    {[{:rel, n, c.seq, frame}], %{c | seq: c.seq + 1}, true}
  end

  defp fuzz_rel(n, c, frame, dying?),
    do: {[{:rel, n, c.seq, frame}], sent(c, [{c.seq, frame}], 1, 0), dying?}

  defp sent(c, rels, nseq, nmseq),
    do: %{c | seq: c.seq + nseq, mseq: c.mseq + nmseq, last: Enum.take(rels ++ c.last, 4)}

  # ---- the same stream in a world

  defp act({:move, n, seq, mseq, dx, dy}, run), do: move(run, n, seq, mseq, dx, dy)
  defp act({:rel, n, seq, frame}, run), do: rel(run, n, seq, frame)
  defp act({:ack, n}, run), do: ack(run, n)
  defp act({:bundle, n, rels}, run), do: say(run, n, data(run, n, rels))
  defp act({:bye, n}, run), do: say(run, n, <<6, run.clients[n].sid::32-little>>)

  defp act({:hello, n, nonce}, run) do
    run = update_in(run.clients[n], &Map.merge(&1, %{old_sid: &1.sid, cookie: nil}))
    say(run, n, <<1, nonce::64-little, 0::size(23 * 8)>>)
  end

  defp act({:connect, n, nonce}, run) do
    run = say(run, n, <<3, nonce::64-little, run.clients[n].cookie::64-little>>)
    put_in(run.clients[n].sid, nil)
  end

  defp act({:hello_msg, n}, run), do: rel(run, n, 1, Wire.hello_frame(Atom.to_string(n)))
  defp act({:await, n, field}, run), do: await(run, n, field)

  defp act({:stale_move, n, seq, mseq, dx, dy}, run),
    do: move(run, n, seq, mseq, dx, dy, sid: run.clients[n].old_sid)

  defp act({:ghost, n, seq, mseq, dx, dy}, run), do: act({:stale_move, n, seq, mseq, dx, dy}, run)
  defp act({:stale_ack, n}, run), do: ack(run, n, sid: run.clients[n].old_sid)

  defp fuzz_world(rxc?, names, plan) do
    run = Map.put(start(rxc?), :loose, true)
    run = Enum.reduce(names, run, &client(&2, &1))
    run = join(run, names, 1000)
    for n <- names, do: assert(session(n, run).player != nil)

    run =
      Enum.reduce(plan, run, fn %{pre: pre, mid: mid, post: post}, run ->
        run = Enum.reduce(pre, run, &act/2)
        run = tick(run, nil, fn run -> Enum.reduce(mid, run, &act/2) end)
        Enum.reduce(post, run, &act/2)
      end)

    run = ticks(run, 3)
    clients = Map.new(run.clients, fn {n, c} -> {n, read_rest(c, 50)} end)
    for {_, c} <- clients, do: :gen_udp.close(c.sock)
    %{run | clients: clients}
  end

  for seed <- @fuzz_seeds do
    test "a random stream (seed #{seed}) with the fast path off and on: the same ticks and datagrams" do
      seed = unquote(seed)
      names = for i <- 1..@fuzz_clients, do: :"c#{i}"
      plan = fuzz_plan(seed, names, @fuzz_ticks)
      if who = System.get_env("RXFUZZ_PLAN"), do: for({e, i} <- Enum.with_index(plan, 4), do: IO.puts("PLAN #{i} " <> inspect(for(w <- [:pre, :mid, :post], a <- e[w], elem(a, 1) == String.to_atom(who), do: {w, a}), limit: :infinity, width: :infinity, binaries: :as_binaries)))

      try do
        off = fuzz_world(false, names, plan)
        stop()
        on = fuzz_world(System.get_env("RXFUZZ_SELF") != "1", names, plan)
        compare_obs(off.obs, on.obs)

        for {name, c} <- off.clients do
          assert c.log == on.clients[name].log, "the datagrams sent to #{name}"
          assert c.recv_next == on.clients[name].recv_next
        end

        # the stream was not an empty one: clients were sent TICK_ENDs, and C took a good share of the datagrams
        assert Enum.sum(for {_, c} <- off.clients, do: length(c.log)) > div(@fuzz_ticks * @fuzz_clients, 2)
        if System.get_env("RXFUZZ_SELF") != "1", do: assert(Enum.sum(Map.values(on.handled)) > @fuzz_ticks)
      rescue
        e ->
          IO.puts(:stderr, "rx random differential: failing seed #{seed} (replay: RXFUZZ_SEED=#{seed} mix test test/rx_shard_test.exs)")
          reraise e, __STACKTRACE__
      end
    end
  end

  # ------------------------------------------------------------------ one shard, by hand

  test "a shard with rxc: C's lane, the hand-over at a USE and back, and the session's own number in between" do
    run = start(true)
    run = run |> client(:a) |> join([:a], 500)
    slot = slot_of(:a, run)
    # joined at this tick's phase 1 and handed to C at its end, with the number after HELLO
    assert {2, :never, false, @s} = ViewNif.rx_peek(slot)
    assert ViewNif.rx_find(@s, session(:a, run).sockaddr) == {slot, run.clients.a.sid}

    run = run |> move(:a, 2, 1, 1.0, 0.0) |> move(:a, 3, 2, 0.0, 1.0) |> tick()
    # Elixir's session never saw them: its number is the hand-over's, C's is the lane's
    assert %Session{recv_next: 2, inbox: []} = session(:a, run)
    assert {4, last, false, @s} = ViewNif.rx_peek(slot)
    assert is_integer(last)
    assert {4, _, _, _, false} = ViewNif.sess_info(slot)
    assert {_, _, +0.0, 1.0, 0, 2, _, _, _} = ViewNif.p1_peek(slot, Farm.Clock.now())

    # a USE: C gives the lane back with its number, Elixir delivers it, and C has the lane again after phase 1
    run = run |> rel(:a, 4, Wire.use_frame(3)) |> tick()
    assert %Session{recv_next: 5, inbox: []} = session(:a, run)
    assert {5, _, false, @s} = ViewNif.rx_peek(slot)
    assert :sys.get_state(Shard.name(@s)).rxslow == []

    # a message out of order keeps the lane in Elixir until the gap closes
    run = run |> move(:a, 6, 4, 1.0, 0.0) |> tick()
    assert {5, _, true, @s} = ViewNif.rx_peek(slot)
    assert %Session{recv_next: 5, ooo: ooo} = session(:a, run)
    assert Map.keys(ooo) == [6]
    assert :sys.get_state(Shard.name(@s)).rxslow == [run.clients.a.addr]
    run = run |> ack(:a) |> tick()
    assert {5, _, true, @s} = ViewNif.rx_peek(slot)
    run = run |> move(:a, 5, 5, 0.0, 1.0) |> tick()
    assert {7, _, false, @s} = ViewNif.rx_peek(slot)
    assert :sys.get_state(Shard.name(@s)).rxslow == []
    # 5 then 6: the direction of 6 stays
    assert {_, _, 1.0, +0.0, 0, 4, _, _, _} = ViewNif.p1_peek(slot, Farm.Clock.now())

    # the BYE ends the native registration with the player
    run = say(run, :a, <<6, run.clients.a.sid::32-little>>) |> tick()
    assert session(:a, run) == nil
    assert ViewNif.rx_peek(slot) == :off
    assert ViewNif.rx_tab(@s) |> elem(1) == 0
  end

  test "rxc needs the drain: a shard in gen_udp's active mode ignores it" do
    pid =
      start_supervised!(
        {Shard, idx: 6, port: 0, terrain: NetherFarm.Terrain.open(), rxdrain: false, rxc: true},
        id: :plain
      )

    st = :sys.get_state(pid)
    assert st.rx == nil and st.rxc == false
  end
end
