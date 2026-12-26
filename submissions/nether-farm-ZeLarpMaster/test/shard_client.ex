defmodule NetherFarm.ShardClient do
  @moduledoc false
  # One shard (idx 3) on a loopback port, one client socket and the shard's phase 1 driven by hand: what
  # `P1ShardTest` and the real-shard test of `TerrainTest` share, in every receive mode (see `FarmNet`).
  #
  #   ctx = ShardClient.start(terrain, mode)    inside a setup: `{:ok, ShardClient.start(...)}` gives the test's context
  #   sid = ShardClient.connect(ctx)             the handshake
  #   ShardClient.send_rel(ctx, sid, 1, frame)   one reliable message
  #   ShardClient.await(ctx, fun)                until the shard's state satisfies `fun` (active mode only)
  #   ShardClient.phase1(ctx, tick)              phase 1 by hand, `{count}` of the live players
  #
  # In a drain mode the shard reads its socket only at a phase 1 (or the end of a phase 2): `send_rel` and the
  # handshake wait until the kernel queued the datagram (SO_MEMINFO), `connect` runs a phase 1 of tick 0 per
  # handshake step (no player exists yet: it only drains), `await` has nothing to wait for (the datagrams are
  # in the queue; the test's next `phase1/2` handles them) and `drain/1` is a phase 1 that does so on purpose.

  import ExUnit.Callbacks
  import ExUnit.Assertions
  alias NetherFarm.{FarmNet, Shard, Snapshot, ViewNif}

  @idx 3
  @ip {127, 0, 0, 1}

  @doc "Start the snapshot and the shard of index 3 in `mode`; the map is the test's context (`shard`, `sock`, `port`, `c`, `mode`); `masks?`: the native step gets the terrain's layer masks."
  def start(terrain, mode, masks? \\ false) do
    start_supervised!(Snapshot)
    ViewNif.p1_reset()
    if masks?, do: :ok = ViewNif.p1_terrain(NetherFarm.Terrain.masks(terrain))
    {:ok, shard} = Shard.start_link([idx: @idx, port: 0, terrain: terrain] ++ FarmNet.shard_opts(mode))
    unless FarmNet.mode_ok?(shard, mode), do: flunk("the shard does not run in mode #{mode}")
    sock = :sys.get_state(shard).sock
    {:ok, port} = :inet.port(sock)
    {:ok, c} = :gen_udp.open(0, [:binary, active: false])

    on_exit(fn ->
      ViewNif.p1_reset()
      if Process.alive?(shard), do: GenServer.stop(shard)
    end)

    %{shard: shard, sock: sock, port: port, c: c, mode: mode}
  end

  defp step(ctx, d) do
    before = FarmNet.queued(ctx.sock)
    :ok = :gen_udp.send(ctx.c, @ip, ctx.port, d)
    if ctx.mode != :active, do: FarmNet.wait_queued(ctx.sock, before)
    :ok
  end

  def connect(ctx) do
    nonce = 0x1122334455667788
    :ok = step(ctx, <<1, nonce::64-little, 0::size(8 * 23)>>)
    if ctx.mode != :active, do: phase1(ctx, 0)
    {:ok, {_, _, <<2, ^nonce::64-little, cookie::64-little>>}} = :gen_udp.recv(ctx.c, 0, 2000)
    :ok = step(ctx, <<3, nonce::64-little, cookie::64-little>>)
    if ctx.mode != :active, do: phase1(ctx, 0)
    {:ok, {_, _, <<4, ^nonce::64-little, sid::32-little>>}} = :gen_udp.recv(ctx.c, 0, 2000)
    sid
  end

  def send_rel(ctx, sid, seq, frame) do
    step(ctx, <<5, sid::32-little, 0::32, 0::32, 0::32, 0, 1, 1::16-little, seq::32-little, byte_size(frame)::16-little, frame::binary>>)
  end

  @doc "A datagram of any kind (a BYE, say) to the shard."
  def send_raw(ctx, d), do: step(ctx, d)

  @doc """
  Wait until the shard's state (`pending` counting the DATA that queued in `arrived`) satisfies `fun`: active mode.
  In a drain mode there is nothing to poll: the shard has not read its socket, `send_rel/4` waited for the kernel's queue.
  """
  def await(ctx, fun, n \\ 200)
  def await(%{mode: mode}, _fun, _n) when mode != :active, do: :ok

  def await(ctx, fun, n) do
    st = :sys.get_state(ctx.shard)
    st = %{st | pending: Enum.into(st.arrived, st.pending, &{&1, true})}

    cond do
      fun.(st) -> st
      n == 0 -> flunk("the shard never got there: #{inspect(Map.take(st, [:pending, :sessions]), limit: 5)}")
      true -> Process.sleep(10) && await(ctx, fun, n - 1)
    end
  end

  @doc "Phase 1 of `tick` on the shard; returns the number of live players."
  def phase1(_ctx, tick) do
    send(Shard.name(@idx), {:phase1, tick, 0.0, 0.0, self()})
    assert_receive {:done, 1, @idx, ^tick, count}, 2000
    count
  end

  @doc "Make the shard read its socket now (a drain mode): a phase 1 of `tick`, for the tests that look at the state before their next phase 1 would. No-op in active mode."
  def drain(%{mode: :active}, _tick), do: :ok
  def drain(ctx, tick), do: phase1(ctx, tick) && :ok

  @doc """
  Every session of the shard has been silent for 6 s. (rxc) C's own time of a session goes back by an ack
  datagram of the past, fed in the shard's process: nothing else of the session changes.
  """
  def age(ctx) do
    :sys.replace_state(ctx.shard, fn st ->
      if st.rxc do
        now = System.monotonic_time(:millisecond)

        blob =
          for {{{a, b, c, d}, port}, s} <- st.sessions, s.player != nil, into: <<>> do
            dgram = <<5, s.id::32-little, 0::32, 0::32, 0::32, 0, 1, 0::16>>
            <<a, b, c, d, port::16, byte_size(dgram)::16-little, dgram::binary>>
          end

        {_codes, <<>>} = ViewNif.rx_feed(@idx, now - 6000, blob)
      end

      %{st | sessions: Map.new(st.sessions, fn {a, s} -> {a, %{s | last_rx: s.last_rx - 6000}} end)}
    end)

    :ok
  end

  def only_player(ctx) do
    [{_addr, s}] = Map.to_list(:sys.get_state(ctx.shard).sessions)
    s
  end
end
