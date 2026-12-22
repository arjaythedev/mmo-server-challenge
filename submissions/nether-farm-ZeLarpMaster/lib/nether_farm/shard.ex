defmodule NetherFarm.Shard do
  @moduledoc """
  One shard owns one UDP port (16 ports, 16 shards): its socket, the handshake, and the sessions
  of the clients that connected to that port. A client never changes port, so its whole life is
  on one shard and no shard touches another's sessions.

  Each tick the coordinator drives two phases, with a barrier between them:

    1. `:phase1`: drop dead sessions, apply every session's queued inputs, move its player, and
       publish this shard's players into the shared `NetherFarm.Snapshot`.
    2. `:phase2`: for each player, read the snapshot around it, work out who enters and leaves
       its view, and send its datagrams (reliable messages, STATE, TICK_END).

  Datagrams arriving between phases are handled as they come (acks, reliable reassembly, parsing);
  the game messages they carry wait in the session's inbox for the next phase 1.
  """

  use GenServer

  alias NetherFarm.{Config, Core, Player, Pool, Session, SendNif, Snapshot, Terrain, ViewNif, Wire}
  alias NetherFarm.Farm.{Play, Stripe}

  # a client silent this long is gone
  @idle_ms 5_000
  # a connection that never says HELLO is dropped after this long
  @hello_ms 5_000
  # the farm chunks each player holds are looked at every this many ticks (staggered by shard)
  @farm_every 4
  @farm_ops [:plant, :water, :harvest, :sell, :buy]
  def name(i), do: :"nf_shard_#{i}"
  def names, do: for(i <- 0..(Config.shards() - 1), do: name(i))

  def start_link(opts),
    do: GenServer.start_link(__MODULE__, opts, name: name(Keyword.fetch!(opts, :idx)))

  @impl true
  def init(opts) do
    Process.flag(:min_heap_size, 8_000_000)
    Process.flag(:fullsweep_after, 100)
    prof = NetherFarm.Prof.timing?()
    idx = Keyword.fetch!(opts, :idx)
    port = Keyword.fetch!(opts, :port)

    # NF_RXDRAIN=1: the socket is passive and the shard reads it itself (see `drain/1`)
    rxdrain? = Keyword.get_lazy(opts, :rxdrain, fn -> System.get_env("NF_RXDRAIN") == "1" end)

    {:ok, sock} =
      :gen_udp.open(port, [
        {:inet_backend, :socket},
        :binary,
        ip: {0, 0, 0, 0},
        active: not rxdrain?,
        recbuf: 32 * 1024 * 1024,
        sndbuf: 32 * 1024 * 1024,
        buffer: 4096,
        read_packets: 256
      ])

    {:ok, bufs} = :inet.getopts(sock, [:recbuf, :sndbuf])
    IO.puts(:stderr, "shard #{idx}: socket buffers #{inspect(bufs)}")
    fd = SendNif.fd(sock)
    if System.get_env("NF_DF") == "1", do: enable_df(idx, fd)
    rx = if rxdrain?, do: rxdrain_start(idx, sock, fd), else: nil
    if idx == 0 and not rxdrain?, do: IO.puts(:stderr, "shard 0: NF_RXDRAIN off (gen_udp active)")
    # NF_RXC=1 (only with the drain): the common datagrams of a joined client are handled in C (c_src/rx_core.c)
    rxc? = Keyword.get_lazy(opts, :rxc, fn -> System.get_env("NF_RXC") == "1" end)

    cond do
      idx != 0 or not rxc? -> :ok
      rx == nil -> IO.puts(:stderr, "shard 0: NF_RXC=1 ignored (it needs NF_RXDRAIN=1)")
      true -> IO.puts(:stderr, "shard 0: NF_RXC=1 on (acks and lone in-order MOVEs of joined clients are handled in C)")
    end

    # a restarted shard has no sessions: the C table and slots of the dead one must not outlive it
    if rxc? and rx != nil, do: ViewNif.rx_reset(idx)

    {:ok,
     %{
       idx: idx,
       prof: prof,
       sock: sock,
       fd: fd,
       # nil: gen_udp's active messages; else the counters of `drain/1` (NF_RXDRAIN=1)
       rx: rx,
       # NF_RXC=1: `drain/1` goes through `ViewNif.rx_drain/5`
       rxc: rxc? and rx != nil,
       # whether `rx` has the third counter (the datagrams C handled)
       rx3: rx != nil and :atomics.info(rx).size >= 3,
       # (rxc) the addresses of the sessions whose reliable lane C gave back to Elixir (or has not taken yet):
       # phase 1 hands it over again once nothing of theirs waits (`rxc_resume/1`)
       rxslow: [],
       drops: :persistent_term.get({NetherFarm, :drops}, nil),
       terrain: Keyword.fetch!(opts, :terrain),
       secret: :crypto.strong_rand_bytes(16),
       sessions: %{},
       # slot => addr, for what the farm stripes send to a session
       slots: %{},
       # the slots of the players published in this tick's phase 1 (u16 each): phase 2's viewers
       live: <<>>,
       # the sessions with work for the next phase 1 (an inbox, events still to hand over, dead): the
       # rest cost nothing per tick. `addr => true`
       pending: %{},
       # the addresses whose DATA gave them an inbox (or a reason to die) since the last phase 1: what `pending` is
       # for the other causes, as a list (a map put per datagram cost more than the rest of the handling)
       arrived: [],
       # the acks of the datagrams of the current drain: slot u16, ack u32, recv_next u32 each (flush_rx)
       rxq: <<>>,
       hotspot: {0.0, 0.0},
       hotspot_k: nil,
       # NF_HSB=1: the HOTSPOT frame goes to the idle sessions' native queues in one call (`broadcast_hotspot/4`)
       hsb: Keyword.get_lazy(opts, :hsb, fn -> System.get_env("NF_HSB") == "1" end)
     }}
  end

  # NF_DF=1: IP_MTU_DISCOVER = IP_PMTUDISC_DO (2) on the shard's socket, so the kernel sets DF and skips the
  # hashed IP id of every datagram. The line shows the value read back: for shard 0, and for any other shard
  # whose socket did not take it.
  defp enable_df(idx, fd) do
    res = SendNif.mtu_discover(fd, 2)

    if idx == 0 or res != {:ok, 2},
      do: IO.puts(:stderr, "shard #{idx}: NF_DF=1 IP_MTU_DISCOVER #{inspect(res)} (2 = PMTUDISC_DO)")
  end

  # ------------------------------------------------------------------ the network

  @impl true
  def handle_info({:udp, _sock, ip, port, data}, %{prof: true} = st) do
    t = now_us()
    st = flush_rx(on_datagram(Wire.parse_hot(data), {ip, port}, now(), st))
    pacc(:udp_n, 1)
    pacc(:udp_us, now_us() - t)
    {:noreply, st}
  end

  def handle_info({:udp, _sock, ip, port, data}, st) do
    {:noreply, flush_rx(on_datagram(Wire.parse_hot(data), {ip, port}, now(), st))}
  end

  def handle_info({:phase1, tick, hx, hy, coord}, st) do
    st = drain(st)
    t0 = now_us()
    {st, count} = phase1(st, tick, hx, hy)
    prof(st, coord, :p1, tick, t0, if(st.prof, do: {pacc_take(:p1_inbox), pacc_take(:p1_nif)}, else: {}))
    send(coord, {:done, 1, st.idx, tick, count})
    {:noreply, st}
  end

  def handle_info({:build, tick, coord}, st) do
    t0 = now_us()
    built = Snapshot.build(st.idx)
    prof(st, coord, :build, tick, t0, {})
    send(coord, {:done, :build, st.idx, tick, built})
    {:noreply, st}
  end

  def handle_info({:phase2, tick, coord, tables}, st) do
    t0 = now_us()

    gc0 =
      if st.prof,
        do:
          elem(
            :erlang.process_info(self(), :garbage_collection)
            |> elem(1)
            |> List.keyfind(:minor_gcs, 0),
            1
          )

    st = phase2(st, tick, tables)
    # the handshake steps that came in during phase 2 are answered now, not a whole tick later
    st = drain(st)

    if st.prof do
      gc =
        elem(
          :erlang.process_info(self(), :garbage_collection)
          |> elem(1)
          |> List.keyfind(:minor_gcs, 0),
          1
        )

      extra =
        {pacc_take(:view), pacc_take(:pack), pacc_take(:send), pacc_take(:dgrams), gc - gc0,
         pacc_take(:udp_n), pacc_take(:udp_us), pacc_take(:udp_c)}

      prof(st, coord, :p2, tick, t0, extra)
    end

    send(coord, {:done, 2, st.idx, tick, 0})
    {:noreply, st}
  end

  def handle_info({:farm_out, items}, st), do: {:noreply, farm_out(st, items)}
  def handle_info({:farm_res, slot, id, op, res}, st), do: {:noreply, farm_res(st, slot, id, op, res)}
  def handle_info({:farm_freed, slot, id}, st), do: {:noreply, farm_freed(st, slot, id)}

  def handle_info(_other, st), do: {:noreply, st}

  # ------------------------------------------------------------------ NF_RXDRAIN: reading the socket natively

  # The socket is passive: the BEAM never polls it (so a transmit completion has no sleeper to wake).
  # The shard reads what is waiting at the start of phase 1 and at the end of phase 2 with
  # `SendNif.rx_drain` (recvmmsg) and handles each datagram like a `{:udp, ...}` message.
  @drain_max 8192

  defp rxdrain_start(idx, sock, fd) do
    case rxdrain_probe(fd) do
      :ok ->
        if idx == 0, do: IO.puts(:stderr, "shard 0: NF_RXDRAIN=1 on (passive socket, recvmmsg at phase 1 and phase 2 end)")
        :persistent_term.get({NetherFarm, :rx}, nil) || :atomics.new(3, [])

      {:error, reason} ->
        IO.puts(:stderr, "shard #{idx}: NF_RXDRAIN=1 not usable (#{inspect(reason)}); gen_udp active mode")
        :ok = :inet.setopts(sock, active: true)
        nil
    end
  end

  defp rxdrain_probe(fd) do
    case SendNif.rx_drain(fd, 1) do
      {_, _, 0} -> :ok
      {_, _, errno} -> {:error, {:errno, errno}}
    end
  rescue
    e -> {:error, e}
  end

  defp drain(%{rx: nil} = st), do: st

  # NF_RXC=1: C reads the socket and handles what it can (their `last_rx` is `now`, kept in C); the declined
  # datagrams come back, each with the `recv_next` C had if this datagram ends C's hold on the session's lane
  defp drain(%{rx: rx, fd: fd, rxc: true} = st) do
    now = now()
    {n, blob, errno, handled, ns} = ViewNif.rx_drain(fd, @drain_max, st.idx, now, if(st.prof, do: 1, else: 0))
    if errno != 0, do: IO.puts(:stderr, "shard #{st.idx}: recvmmsg failed (errno #{errno})")

    if n > 0 do
      :atomics.add(rx, 1, n)
      rx_max(rx, n)
      if handled > 0 and st.rx3, do: :atomics.add(rx, 3, handled)
      t = now_us()
      st = if blob == <<>>, do: st, else: blob |> drain_declined(now, st) |> flush_rx()

      if st.prof do
        pacc(:udp_n, n)
        pacc(:udp_c, handled)
        pacc(:udp_us, now_us() - t + div(ns, 1000))
      end

      st
    else
      st
    end
  end

  defp drain(%{rx: rx, fd: fd} = st) do
    {n, blob, errno} = SendNif.rx_drain(fd, @drain_max)
    if errno != 0, do: IO.puts(:stderr, "shard #{st.idx}: recvmmsg failed (errno #{errno})")

    if n > 0 do
      :atomics.add(rx, 1, n)
      rx_max(rx, n)
      t = now_us()
      st = blob |> drain_each(now(), st) |> flush_rx()

      if st.prof do
        pacc(:udp_n, n)
        pacc(:udp_us, now_us() - t)
      end

      st
    else
      st
    end
  end

  # `now` is read once per drain: a session's last_rx is the start of the drain that had its datagram
  defp drain_each(blob, now, st) do
    for <<a, b, c, d, port::16, len::16-little, data::binary-size(len) <- blob>>, reduce: st do
      st -> on_datagram(Wire.parse_hot(data), {{a, b, c, d}, port}, now, st)
    end
  end

  defp drain_declined(blob, now, st) do
    for <<a, b, c, d, port::16, len::16-little, rn::32-little, data::binary-size(len) <- blob>>, reduce: st do
      st ->
        addr = {{a, b, c, d}, port}
        st = if rn == 0, do: st, else: rxc_take(st, addr, rn, data)
        on_datagram(Wire.parse_hot(data), addr, now, st)
    end
  end

  # C was handling this session's datagrams and declined this DATA: from here the reliable lane is Elixir's again,
  # starting at the number C expected next (ours is as old as the last hand-over), until `rxc_resume/1`
  defp rxc_take(st, addr, rn, <<5, sid::32-little, _::binary>>) do
    case st.sessions do
      %{^addr => %Session{id: ^sid, player: %Player{}} = s} ->
        %{st | sessions: Map.put(st.sessions, addr, %{s | recv_next: rn}), rxslow: [addr | st.rxslow]}

      # the session was dropped or replaced by an earlier datagram of this drain: its native state is gone too
      _ ->
        st
    end
  end

  defp rxc_take(st, _addr, _rn, _data), do: st

  # After phase 1 emptied the inboxes: C takes the lane of the sessions it had given back (and of those that
  # just joined) when nothing of theirs waits out of order; the others are asked again next tick. C ignores an
  # entry of a session it already handles.
  defp rxc_resume(%{rxslow: []} = st), do: st

  defp rxc_resume(st) do
    {entries, keep} =
      Enum.reduce(st.rxslow, {[], []}, fn addr, {entries, keep} ->
        case st.sessions do
          %{^addr => %Session{player: %Player{slot: slot}, inbox: [], dead: nil, ooo: ooo, recv_next: rn}}
          when map_size(ooo) == 0 and rn <= 0xFFFFFFFF ->
            {[<<slot::16-little, rn::32-little>> | entries], keep}

          %{^addr => %Session{player: %Player{}, dead: nil}} ->
            {entries, [addr | keep]}

          _ ->
            {entries, keep}
        end
      end)

    if entries != [], do: ViewNif.rx_resume(IO.iodata_to_binary(entries))
    %{st | rxslow: Enum.uniq(keep)}
  end

  # the acks and next reliable numbers of the DATA datagrams just handled go to the native sessions in one call
  # (in arrival order, so the last one of a session wins, as with one call per datagram)
  defp flush_rx(%{rxq: <<>>} = st), do: st

  defp flush_rx(%{rxq: q} = st) do
    ViewNif.sess_rx_batch(q)
    %{st | rxq: <<>>}
  end

  # the largest single drain: a compare-and-swap max
  defp rx_max(rx, n) do
    cur = :atomics.get(rx, 2)
    if n > cur and :atomics.compare_exchange(rx, 2, cur, n) != :ok, do: rx_max(rx, n)
  end

  defp on_datagram({:hello, nonce}, addr, _now, st) do
    reply(st, addr, Wire.challenge(nonce, cookie(st, addr, nonce, epoch())))
    st
  end

  defp on_datagram({:connect, nonce, cookie}, addr, _now, st) do
    e = epoch()

    if cookie == cookie(st, addr, nonce, e) or cookie == cookie(st, addr, nonce, e - 1) do
      connect(st, addr, nonce)
    else
      st
    end
  end

  # a DATA with one MOVE in order (nothing waiting out of order): Session.on_data's work for it, in one step
  defp on_datagram({:move_data, session, ack, seq, mseq, dx, dy}, addr, now, st) do
    case st.sessions do
      %{^addr => %Session{id: ^session, recv_next: ^seq, ooo: ooo, inbox: inbox, dead: dead} = s} when map_size(ooo) == 0 ->
        s = %{s | last_rx: now, recv_next: seq + 1, inbox: [{:move, mseq, dx, dy} | inbox]}
        data_in(st, addr, s, ack, inbox == [] and dead == nil)

      _ ->
        body = <<13::16-little, 0x02, mseq::32-little, dx::float-32-little, dy::float-32-little>>
        on_datagram({:data, session, ack, [{seq, body}]}, addr, now, st)
    end
  end

  defp on_datagram({:data, session, ack, rels}, addr, now, st) do
    case st.sessions do
      %{^addr => %Session{id: ^session, inbox: inbox, dead: dead} = s} ->
        data_in(st, addr, Session.on_data(s, rels, now), ack, inbox == [] and dead == nil)

      _ ->
        st
    end
  end

  defp on_datagram({:bye, session}, addr, _now, st) do
    case st.sessions do
      %{^addr => %Session{id: ^session} = s} -> drop(st, addr, s, false)
      _ -> st
    end
  end

  defp on_datagram(:ignore, _addr, _now, st), do: st

  # the session after the DATA: the ack and the next reliable number we expect go to the native session (a `busy` answer
  # is fine: the client's next datagram says it again); a session that had nothing waiting and has now an inbox (or must
  # die) is visited by the next phase 1. `idle?`: nothing was waiting before (else it is already in `pending`/`arrived`)
  defp data_in(st, addr, %Session{} = s, ack, idle?) do
    st = if s.player, do: %{st | rxq: <<st.rxq::binary, s.player.slot::16-little, ack::32-little, s.recv_next::32-little>>}, else: st
    arrived = if idle? and (s.inbox != [] or s.dead != nil), do: [addr | st.arrived], else: st.arrived
    %{st | sessions: Map.put(st.sessions, addr, s), arrived: arrived}
  end

  defp connect(st, addr, nonce) do
    case st.sessions do
      %{^addr => %Session{nonce: ^nonce, id: id}} ->
        # our ACCEPT was lost: say it again
        reply(st, addr, Wire.accept(nonce, id))
        st

      _ ->
        # a new connection (a reconnecting client may reuse its address): the old one is gone
        st =
          case st.sessions do
            %{^addr => old} -> drop(st, addr, old, false)
            _ -> st
          end

        id = :rand.uniform(0xFFFFFFFF)
        reply(st, addr, Wire.accept(nonce, id))
        %{st | sessions: Map.put(st.sessions, addr, Session.new(id, addr, nonce, now()))}
    end
  end

  # forget a session; its player disappears from the snapshot at the next phase 1
  defp drop(st, addr, %Session{} = s, say_bye?) do
    st = if s.player, do: gone(st, s.player), else: st
    if say_bye?, do: reply(st, addr, Wire.bye(s.id))
    %{st | sessions: Map.delete(st.sessions, addr)}
  end

  defp reply(st, {ip, port}, bytes), do: :gen_udp.send(st.sock, ip, port, bytes)

  # a stateless address-verification cookie, bound to the client's address and the nonce
  defp cookie(st, {{a, b, c, d}, port}, nonce, epoch) do
    <<cookie::64-little, _::binary>> =
      :crypto.mac(
        :hmac,
        :sha256,
        st.secret,
        <<a, b, c, d, port::16, nonce::64-little, epoch::64-little>>
      )

    cookie
  end

  # NF_PROF=1 instrumentation: per-shard timings sent to the coordinator, accumulators in the
  # process dictionary
  defp now_us, do: System.monotonic_time(:microsecond)
  defp pacc(key, v), do: Process.put(key, (Process.get(key) || 0) + v)
  defp pacc_take(key), do: Process.put(key, 0) || 0

  defp prof(%{prof: true} = st, coord, phase, tick, t0, extra),
    do: send(coord, {:prof, phase, st.idx, tick, t0, now_us(), extra})

  defp prof(_st, _coord, _phase, _tick, _t0, _extra), do: :ok

  defp epoch, do: div(System.monotonic_time(:second), 10)
  defp now, do: System.monotonic_time(:millisecond)

  # ------------------------------------------------------------------ phase 1: inputs and movement

  # every @scan_every ticks (staggered by shard) the idle and the HELLO-less sessions are marked dead
  @scan_every 20

  defp phase1(st, tick, hx, hy) do
    t0 = if st.prof, do: now_us()
    now = now()
    st = broadcast_hotspot(st, tick, hx, hy)
    st = if rem(tick + st.idx, @scan_every) == 0, do: scan_idle(st, now), else: st
    {st, moves} = run_pending(st, tick, now)
    st = rxc_resume(st)
    t1 = if st.prof, do: now_us()
    # the native step: MOVEs applied, every player of the shard moved, records published, TICK_END's
    # layer and move_seq handed to the sessions; it answers with this tick's live slots
    live = ViewNif.p1_run(st.idx, tick, moves)
    if rem(tick + st.idx, @farm_every) == 0, do: farm_poll(st)

    if st.prof do
      pacc(:p1_inbox, t1 - t0)
      pacc(:p1_nif, now_us() - t1)
    end

    {%{st | live: live}, div(byte_size(live), 2)}
  end

  # only the sessions with work are visited: a session without a message to apply, events to hand
  # over or a reason to die costs nothing this tick
  defp run_pending(%{pending: pending, arrived: []} = st, _tick, _now) when map_size(pending) == 0, do: {st, <<>>}

  defp run_pending(st, tick, now) do
    {st, keep, moves} =
      Enum.reduce(Map.keys(st.pending) ++ st.arrived, {st, %{}, []}, fn addr, {st, keep, moves} ->
        case st.sessions do
          %{^addr => s} ->
            case run_session(s, tick, st, now) do
              {:drop, s} ->
                st = reply_drop(st, addr, s)
                {%{st | sessions: Map.delete(st.sessions, addr)}, keep, moves}

              {:keep, s2, mv} ->
                s2 = flush_events(s2)
                keep = if s2.events == [], do: keep, else: Map.put(keep, addr, true)
                st = if s.player == nil and s2.player != nil, do: joined(st, addr, s2.player.slot), else: st
                {%{st | sessions: Map.put(st.sessions, addr, s2)}, keep, mv ++ moves}
            end

          _ ->
            {st, keep, moves}
        end
      end)

    {%{st | pending: keep, arrived: []}, moves |> :lists.reverse() |> IO.iodata_to_binary()}
  end

  # a player joined: its slot's address; (rxc) and C takes its lane at the end of this phase 1 (`rxc_resume/1`)
  defp joined(st, addr, slot) do
    st = %{st | slots: Map.put(st.slots, slot, addr)}
    if st.rxc, do: %{st | rxslow: [addr | st.rxslow]}, else: st
  end

  defp scan_idle(st, now) do
    # (rxc) a joined session's `last_rx` is only the time of the last datagram Elixir handled: it is idle if C
    # handled none since either (`cidle`: the slots of those)
    cidle = if st.rxc, do: for(<<slot::16-little <- ViewNif.rx_idle(st.idx, now - @idle_ms)>>, into: %{}, do: {slot, true})

    {sessions, pending} =
      Enum.reduce(st.sessions, {st.sessions, st.pending}, fn {addr, s}, {sessions, pending} ->
        if s.dead == nil and idle?(s, now) and (cidle == nil or s.player == nil or is_map_key(cidle, s.player.slot)),
          do: {Map.put(sessions, addr, %{s | dead: :idle}), Map.put(pending, addr, true)},
          else: {sessions, pending}
      end)

    %{st | sessions: sessions, pending: pending}
  end

  defp idle?(%Session{} = s, now),
    do:
      now - s.last_rx > @idle_ms or
        (s.player == nil and now - s.connected_at > @hello_ms and s.inbox == [])

  # the frames queued for the client go to its native session (a `busy` one keeps them for the next tick)
  defp flush_events(%Session{events: []} = s), do: s

  defp flush_events(%Session{events: events, player: p} = s) do
    case ViewNif.sess_events(p.slot, events |> :lists.reverse() |> IO.iodata_to_binary()) do
      :ok -> %{s | events: []}
      _ -> s
    end
  end

  defp reply_drop(st, addr, %Session{} = s) do
    st = if s.player, do: gone(st, s.player), else: st
    reply(st, addr, Wire.bye(s.id))
    st
  end

  # the player is gone: its native state ends, and the farm stripes that had it as a viewer forget it
  defp gone(st, %Player{id: id, slot: slot}) do
    held = ViewNif.p1_held(slot)
    if held != <<>>, do: farm_gone(held, slot, id)
    ViewNif.p1_close(slot)
    ViewNif.sess_close(slot)
    Snapshot.gone(id, slot)
    %{st | slots: Map.delete(st.slots, slot)}
  end

  # HOTSPOT goes to everyone in the game when the period changes
  defp broadcast_hotspot(st, tick, hx, hy) do
    k = div(tick, Core.hotspot_every())

    cond do
      k == st.hotspot_k -> st
      st.hsb -> broadcast_hotspot_native(st, tick, hx, hy, k)
      true -> broadcast_hotspot_all(st, tick, hx, hy, k)
    end
  end

  # NF_HSB=1: a joined session with nothing queued in Elixir (no events, no inbox, not dying) gets the frame in
  # its native queue right now, in one call for the whole shard: where the old way queued it in `events` and
  # visited the session in this same phase 1 to hand it over, behind nothing and ahead of the inbox's frames,
  # which is the same place. The others (a native queue that was busy, a session with an inbox or events) and
  # the slots the native call refused take the old way.
  defp broadcast_hotspot_native(st, tick, hx, hy, k) do
    frame = Wire.hotspot(tick, hx, hy, Core.hotspot_radius())

    {fast, slow} =
      Enum.reduce(st.sessions, {[], []}, fn
        {_addr, %Session{player: nil}}, acc ->
          acc

        {_addr, %Session{player: p, events: [], inbox: [], dead: nil}}, {fast, slow} ->
          {[<<p.slot::16-little>> | fast], slow}

        {addr, _}, {fast, slow} ->
          {fast, [addr | slow]}
      end)

    refused = ViewNif.sess_events_all(IO.iodata_to_binary(fast), frame)
    slow = for <<slot::16-little <- refused>>, reduce: slow, do: (acc -> [Map.fetch!(st.slots, slot) | acc])

    {sessions, pending} =
      Enum.reduce(slow, {st.sessions, st.pending}, fn addr, {sessions, pending} ->
        s = Map.fetch!(sessions, addr)
        {Map.put(sessions, addr, %{s | events: [frame | s.events]}), Map.put(pending, addr, true)}
      end)

    %{st | sessions: sessions, pending: pending, hotspot: {hx, hy}, hotspot_k: k}
  end

  defp broadcast_hotspot_all(st, tick, hx, hy, k) do
    frame = Wire.hotspot(tick, hx, hy, Core.hotspot_radius())

    sessions =
      Map.new(st.sessions, fn
        {addr, %Session{player: p} = s} when p != nil ->
          {addr, %{s | events: [frame | s.events]}}

        other ->
          other
      end)

    pending = for {addr, %Session{player: p}} when p != nil <- sessions, into: st.pending, do: {addr, true}
    %{st | sessions: sessions, pending: pending, hotspot: {hx, hy}, hotspot_k: k}
  end

  defp run_session(%Session{} = s, tick, st, _now) do
    if s.dead != nil, do: {:drop, s}, else: apply_inbox(s, tick, st)
  end

  # the messages in arrival order; the MOVEs are collected for the native step (newest first)
  defp apply_inbox(%Session{inbox: inbox} = s, tick, st) do
    {s, moves} =
      Enum.reduce(Enum.reverse(inbox), {%{s | inbox: []}, []}, fn msg, {s, moves} ->
        apply_msg(msg, s, moves, tick, st)
      end)

    if s.dead != nil, do: {:drop, s}, else: {:keep, s, moves}
  end

  # nil when the switch was made, else the REJECT reason: 16 when the cell (or the layer number)
  # does not allow it, 17 when the cell does but the layer is locked (a map's `free` header). The
  # native step checks the cell, so a locked layer is checked here first (only on maps that lock one).
  defp layer_reject(slot, layer, terrain) do
    if layer < 4 and not Terrain.free?(terrain, layer) do
      case ViewNif.p1_peek(slot, 0) do
        {x, y, _, _, _, _, _, _, _} -> if Terrain.allowed?(terrain, x, y, layer), do: 17, else: 16
        :inactive -> 16
      end
    else
      if ViewNif.p1_layer(slot, layer), do: nil, else: 16
    end
  end

  defp apply_msg(_msg, %Session{dead: dead} = s, moves, _tick, _st) when dead != nil, do: {s, moves}

  # before HELLO, the first message must be HELLO; it makes the player
  defp apply_msg({:hello, name}, %Session{player: nil} = s, moves, tick, st), do: {join(s, name, tick, st), moves}
  defp apply_msg(_msg, %Session{player: nil} = s, moves, _tick, _st), do: {%{s | dead: :no_hello}, moves}

  # position, direction, layer and move_seq are native (c_src/p1_core.c)
  defp apply_msg({:move, seq, dx, dy}, %Session{player: p} = s, moves, _tick, _st),
    do: {s, [<<p.slot::16-little, seq::32-little, dx::float-32-little, dy::float-32-little>> | moves]}

  defp apply_msg({:layer, _seq, layer}, %Session{player: p} = s, moves, _tick, st) do
    case layer_reject(p.slot, layer, st.terrain) do
      nil -> {s, moves}
      reason -> {%{s | events: [Wire.reject(0x04, reason) | s.events]}, moves}
    end
  end

  # the core USE, then the farming layer's loot, rank points and flags
  defp apply_msg({:use, seq} = msg, %Session{player: p} = s, moves, tick, st) do
    {p2, frames} = Player.apply_msg(p, msg, tick, st.terrain)

    if p2.last_use != p.last_use do
      {hx, hy} = st.hotspot
      hot? = ViewNif.p1_swing(p2.slot, tick + 20, hx, hy, Core.hotspot_radius())
      {p3, extra} = Play.after_use(p2, seq, tick, hot?)
      if Play.flags_base(p3) != Play.flags_base(p2), do: ViewNif.p1_set(p3.slot, Play.flags_base(p3), p3.farm.swing_until)

      # a farmer's Silver Key is news: handed to the Announce process, which owns the cooldown and the sending
      if item = Play.rare_find(p3) do
        with {x, y} <- ViewNif.p1_pos(p3.slot), do: NetherFarm.Announce.found(p3.id, p3.name, item, x, y)
      end

      {%{s | player: p3, events: Enum.reverse(frames ++ extra, s.events)}, moves}
    else
      {%{s | player: p2, events: Enum.reverse(frames, s.events)}, moves}
    end
  end

  defp apply_msg(msg, %Session{player: p} = s, moves, tick, st) when is_tuple(msg) and elem(msg, 0) in @farm_ops do
    ctx = %{pos: ViewNif.p1_pos(p.slot), terrain: st.terrain, pid: self()}
    {p2, frames, requests} = Play.act(p, msg, tick, ctx)
    for {i, m} <- requests, do: send(Stripe.name(i), m)
    farm_flags(p, p2)
    {%{s | player: p2, events: Enum.reverse(frames, s.events)}, moves}
  end

  defp apply_msg(msg, %Session{player: p} = s, moves, tick, st) do
    {p, frames} = Player.apply_msg(p, msg, tick, st.terrain)
    {%{s | player: p, events: Enum.reverse(frames, s.events)}, moves}
  end

  defp join(s, name, tick, st) do
    id = Snapshot.next_id()
    slot = NetherFarm.ViewNif.slot_alloc(id)
    name = Player.clean_name(name, id)
    {x, y} = Player.spawn_point(st.terrain)
    Snapshot.put_info(id, Wire.info(id, name))
    {hx, hy} = st.hotspot

    p = %Player{id: id, name: name, x: x, y: y, slot: slot, born: tick}
    {p, farm_frames} = Play.join(p)

    # (newest first) WELCOME, HOTSPOT, then FARM_INFO and INV
    events =
      Enum.reverse(farm_frames, [
        Wire.hotspot(tick, hx, hy, Core.hotspot_radius()),
        Wire.welcome(id, tick, x, y, name)
        | s.events
      ])

    cond do
      # more players than slots: refuse this one
      slot == :full ->
        %{s | dead: :full}

      ViewNif.sess_open(slot, id, s.sockaddr, s.id, s.recv_next) != :ok ->
        ViewNif.slot_free(slot)
        %{s | dead: :busy}

      true ->
        ViewNif.p1_open(slot, st.idx, id, x, y, tick)
        if st.rxc, do: ViewNif.rx_open(slot, st.idx)

        %{s | player: p, events: events}
    end
  end

  # ------------------------------------------------------------------ phase 2: views and datagrams

  # sessions whose unacked reliable backlog passed the limit: phase 1 of the next tick drops them
  defp mark_dead(st, []), do: st

  defp mark_dead(st, slots) do
    dead = for {addr, %Session{player: %{slot: slot}}} <- st.sessions, slot in slots, do: addr

    sessions =
      Enum.reduce(dead, st.sessions, fn addr, sessions ->
        Map.update!(sessions, addr, &%{&1 | dead: :backlog})
      end)

    %{st | sessions: sessions, pending: Enum.reduce(dead, st.pending, &Map.put(&2, &1, true))}
  end

  defp phase2(st, tick, tables) do
    ctx = %{idx: st.idx, fd: st.fd, drops: st.drops, prof: st.prof}
    {{view, pack, send, dgrams}, dead} = Pool.run(st.live, ctx, tick, tables)
    st = mark_dead(st, dead)

    if st.prof do
      pacc(:view, view)
      pacc(:pack, pack)
      pacc(:send, send)
      pacc(:dgrams, dgrams)
    end

    st
  end

  # ------------------------------------------------------------------ the farming layer (see Farm.Stripe)

  # the core flags byte follows the rank and the tool in hand
  defp farm_flags(%Player{} = old, %Player{} = new) do
    base = Play.flags_base(new)
    if base != Play.flags_base(old), do: ViewNif.p1_set(new.slot, base, new.farm.swing_until)
  end

  # the chunks that came into or left the view of this shard's players since the last look, to the stripes
  defp farm_poll(st) do
    case ViewNif.p1_touch(st.idx) do
      <<>> ->
        :ok

      events ->
        by_stripe =
          for <<slot::16-little, op, cx::32-signed-little, cy::32-signed-little <- events>>, reduce: %{} do
            acc ->
              case farm_session(st, slot) do
                %Session{player: %Player{id: id}} ->
                  Map.update(acc, Stripe.stripe_of({cx, cy}), [{slot, id, op, cx, cy}], &[{slot, id, op, cx, cy} | &1])

                _ ->
                  acc
              end
          end

        for {i, list} <- by_stripe, do: send(Stripe.name(i), {:farm_view, self(), :lists.reverse(list)})
        :ok
    end
  end

  defp farm_gone(held, slot, id) do
    by_stripe =
      Enum.group_by(for(<<cx::32-signed-little, cy::32-signed-little <- held>>, do: {cx, cy}), &Stripe.stripe_of/1)

    for {i, chunks} <- by_stripe, do: send(Stripe.name(i), {:farm_gone, self(), slot, id, chunks})
    :ok
  end

  defp farm_session(st, slot) do
    with addr when addr != nil <- Map.get(st.slots, slot), do: Map.get(st.sessions, addr)
  end

  # frames from the stripes for sessions: queued like any event, handed over by the next phase 1
  defp farm_out(st, items) do
    Enum.reduce(items, st, fn {slot, id, frame}, st ->
      case farm_session(st, slot) do
        %Session{player: %Player{id: ^id}, addr: addr} = s -> put_events(st, addr, s, [frame])
        _ -> st
      end
    end)
  end

  defp farm_res(st, slot, id, op, res) do
    case farm_session(st, slot) do
      %Session{player: %Player{id: ^id} = p, addr: addr} = s ->
        {p2, frames} = Play.on_res(p, op, res)
        farm_flags(p, p2)
        s = %{s | player: p2}
        put_events(st, addr, s, frames)

      _ ->
        st
    end
  end

  defp farm_freed(st, slot, id) do
    case farm_session(st, slot) do
      %Session{player: %Player{id: ^id} = p, addr: addr} = s ->
        {p2, frames} = Play.on_freed(p)
        put_events(st, addr, %{s | player: p2}, frames)

      _ ->
        st
    end
  end

  # `frames` oldest first
  defp put_events(st, addr, %Session{} = s, frames) do
    s = %{s | events: Enum.reverse(frames, s.events)}
    %{st | sessions: Map.put(st.sessions, addr, s), pending: Map.put(st.pending, addr, true)}
  end
end
