defmodule NetherFarm.FarmNet do
  @moduledoc false
  # A small UDP test client that speaks the extension messages to real shards, and the world around
  # it: Snapshot, Pool, the stripes, some shards on loopback ports and the real Coordinator (20 ticks a
  # second; the tests wait for frames, never for a time).
  #
  #   world = FarmNet.start_world(mode: ctx.mode)        (inside a setup: start_supervised)
  #   c = FarmNet.connect(world, 0, "bob")               joined, with every frame so far in c.log
  #   c = FarmNet.act(c, Wire.plant_frame(5, 5, 1))          one reliable message, waited for until the shard has it
  #   FarmNet.tick(world, 3)                             three whole ticks (the clock is the test's)
  #   {c, found} = FarmNet.await(c, fn log -> ... end)   until the predicate on the decoded log holds
  #   FarmNet.teleport(world, c, x, y)                   put the player somewhere (test hook: p1_open again)
  #
  # A frame in the log is `{op, payload}`, in the order the client got them (reliable ones once).
  #
  # The receive mode of the shards is the test's choice, never the environment's (the shards are started with
  # `rxdrain:` and `rxc:` set): `:active` (gen_udp active, the fallback), `:drain` (what run.sh ships: NF_RXDRAIN=1,
  # the shard reads its passive socket at the start of phase 1 and the end of phase 2) and `:rxc` (the drain with
  # acks and lone MOVEs handled in C). `modes/0` is the list the test modules are parameterized with.
  # In a drain mode a datagram is handled by the next tick, not before: `say/2` waits until the kernel queued it
  # (SO_MEMINFO), the handshake runs a tick per step, and the session's `recv_next` is not read (with rxc it is
  # stale while C holds the lane).

  import ExUnit.Callbacks
  import ExUnit.Assertions, only: [flunk: 1]
  alias NetherFarm.{Farm, Shard, Snapshot, Terrain, ViewNif, Wire}

  @doc "The receive modes the socket-driven test modules run in (`use ExUnit.Case, parameterize: FarmNet.modes()`)."
  def modes, do: for(m <- [:active, :drain, :rxc], do: %{mode: m})

  @doc "The options that put a `Shard` in receive `mode` whatever the environment says."
  def shard_opts(:active), do: [rxdrain: false, rxc: false]
  def shard_opts(:drain), do: [rxdrain: true, rxc: false]
  def shard_opts(:rxc), do: [rxdrain: true, rxc: true]

  @doc "Whether the shard process `shard` really runs in `mode` (a drain that could not start falls back to active)."
  def mode_ok?(shard, mode) do
    st = :sys.get_state(shard)
    want = shard_opts(mode)
    (st.rx != nil) == want[:rxdrain] and st.rxc == want[:rxc]
  end

  @doc "The bytes the kernel holds for the socket's queued datagrams (SO_MEMINFO's rmem_alloc): it grows with every one."
  def queued(sock) do
    {:ok, [{_, <<rmem::32-native, _::binary>>}]} = :inet.getopts(sock, [{:raw, 1, 55, 36}])
    rmem
  end

  @doc "Wait until `queued(sock)` is above `before` (a datagram reached the shard's socket)."
  def wait_queued(sock, before, n \\ 5000) do
    cond do
      queued(sock) > before -> :ok
      n == 0 -> flunk("a datagram never reached the shard's socket")
      true -> Process.sleep(1) && wait_queued(sock, before, n - 1)
    end
  end

  def start_world(opts \\ []) do
    mode = Keyword.get(opts, :mode, :drain)
    # the view's tables are the 16 strips of the grid: all 16 shards run (the tests use a few)
    ids = Enum.to_list(0..(NetherFarm.Config.shards() - 1))
    terrain = Keyword.get(opts, :terrain, Terrain.open())
    shard_opts = shard_opts(mode)
    start_supervised!(Snapshot)
    start_supervised!(NetherFarm.Pool)
    start_supervised!(NetherFarm.Chat)
    start_supervised!({NetherFarm.Announce, cooldown_ms: 600})
    ViewNif.p1_reset()
    Farm.Clock.start()
    Farm.Offerings.start()
    for i <- 0..(Farm.Stripe.count() - 1), do: start_supervised!(Supervisor.child_spec({Farm.Stripe, idx: i}, id: {:stripe, i}))

    socks =
      for i <- ids, into: %{} do
        pid = start_supervised!(Supervisor.child_spec({Shard, [idx: i, port: 0, terrain: terrain] ++ shard_opts ++ Keyword.take(opts, [:hsb])}, id: {:shard, i}))
        unless mode_ok?(pid, mode), do: flunk("shard #{i} does not run in mode #{mode}")
        {i, :sys.get_state(pid).sock}
      end

    ports = Map.new(socks, fn {i, sock} -> {i, elem(:inet.port(sock), 1)} end)

    # the tests run the ticks themselves (`tick/2`): the clock is theirs, nothing waits for real time
    Farm.Clock.set(100)
    on_exit(fn -> ViewNif.p1_reset() end)
    %{ports: ports, socks: socks, mode: mode, terrain: terrain, hotspot: Keyword.get(opts, :hotspot, {9000.0, 9000.0})}
  end

  @doc """
  Run `n` whole ticks, as the coordinator does (phase 1, build, phase 2, with the barriers), the clock
  set to each tick. Before each, what was sent to the shards and the stripes is handled (`sync/0`).
  """
  def tick(world, n \\ 1, sync? \\ true) do
    Enum.each(1..n, fn _ ->
      if sync?, do: sync()
      t = Farm.Clock.now() + 1
      Farm.Clock.set(t)
      # the stripes wake for their due entries on a real timer; the test's clock is faster, so it wakes them
      if ViewNif.farm_count() > 0, do: for(i <- 0..(Farm.Stripe.count() - 1), do: send(Farm.Stripe.name(i), {:due, 0}))
      Snapshot.clear()
      {hx, hy} = world.hotspot
      pids = for name <- Shard.names(), do: Process.whereis(name)
      for pid <- pids, do: send(pid, {:phase1, t, hx, hy, self()})
      barrier(1, t, length(pids))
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
    end)

    if sync?, do: sync(), else: :ok
  end

  @doc "Run `n` ticks, reading what the clients `cs` were sent every 50 (their acks keep their sessions alive)."
  def run(world, cs, n) do
    cs = if is_list(cs), do: cs, else: [cs]

    if n <= 0 do
      Enum.map(cs, &drain/1)
    else
      tick(world, min(n, 50))
      run(world, Enum.map(cs, &drain/1), n - 50)
    end
  end

  defp barrier(_phase, _t, 0), do: :ok

  defp barrier(phase, t, n) do
    receive do
      {:done, ^phase, _idx, ^t, _} -> barrier(phase, t, n - 1)
    after
      5000 -> flunk("a shard missed phase #{phase} of tick #{t}")
    end
  end

  @doc "Wait until the shards, the chat and the stripes have handled everything sent to them (requests, answers, frames)."
  def sync do
    for _ <- 1..3 do
      for i <- 0..(Farm.Stripe.count() - 1), do: :sys.get_state(Farm.Stripe.name(i))
      if pid = Process.whereis(NetherFarm.Chat), do: :sys.get_state(pid)
      for n <- Shard.names(), do: :sys.get_state(n)
    end

    :ok
  end

  @doc """
  Wait until the shard has received every reliable message `c` said (the datagrams are in flight on loopback).
  In a drain mode `say/2` already waited for the kernel's queue and the shard handles the datagram at the next tick.
  """
  def delivered(c, n \\ 400)
  def delivered(%{mode: mode}, _n) when mode != :active, do: :ok

  def delivered(c, n) do
    s = player_session(c)

    cond do
      s != nil and s.recv_next >= c.seq -> :ok
      n == 0 -> flunk("the shard never got what #{c.name} said")
      true -> Process.sleep(5) && delivered(c, n - 1)
    end
  end

  def connect(world, shard, name) do
    {:ok, sock} = :gen_udp.open(0, [:binary, active: false])
    port = Map.fetch!(world.ports, shard)
    rsock = Map.fetch!(world.socks, shard)
    nonce = :rand.uniform(0xFFFFFFFFFFFF)
    c = %{sock: sock, port: port, rsock: rsock, mode: world.mode, sid: nil, shard: shard, recv_next: 1, ooo: %{}, seq: 1, log: [], id: nil, name: name}
    :ok = send_to(c, <<1, nonce::64-little, 0::size(8 * 23)>>, world)
    {:ok, {_, _, <<2, ^nonce::64-little, cookie::64-little>>}} = :gen_udp.recv(sock, 0, 2000)
    :ok = send_to(c, <<3, nonce::64-little, cookie::64-little>>, world)
    {:ok, {_, _, <<4, ^nonce::64-little, sid::32-little>>}} = :gen_udp.recv(sock, 0, 2000)
    c = %{c | sid: sid}
    c = act(c, Wire.hello_frame(name))
    tick(world, 2)
    {c, _} = await(c, fn log -> Enum.any?(log, &match?({0xA1, _}, &1)) end)
    %{c | id: Enum.find_value(c.log, fn {0x81, <<id::32-little, _::binary>>} -> id; _ -> nil end)}
  end

  # a handshake datagram: in a drain mode the shard answers it at the next tick (after the kernel queued it)
  defp send_to(c, d, world) do
    before = queued(c.rsock)
    :ok = :gen_udp.send(c.sock, {127, 0, 0, 1}, c.port, d)

    if c.mode != :active do
      wait_queued(c.rsock, before)
      tick(world, 1)
    end

    :ok
  end

  def say(c, frames) do
    d = <<5, c.sid::32-little, c.recv_next::32-little, 0::32, 0::32, 0, 1, 1::16-little, c.seq::32-little, byte_size(frames)::16-little, frames::binary>>
    before = queued(c.rsock)
    :ok = :gen_udp.send(c.sock, {127, 0, 0, 1}, c.port, d)
    # a drain mode reads the socket at the ticks only: the datagram is waited for in the kernel's queue
    if c.mode != :active, do: wait_queued(c.rsock, before)
    %{c | seq: c.seq + 1}
  end

  @doc "Receive until `fun.(log)` is truthy (the log is in arrival order); fails after `timeout` ms."
  def await(c, fun, timeout \\ 5000) do
    case fun.(c.log) do
      x when x not in [nil, false] -> {c, x}
      _ ->
        case :gen_udp.recv(c.sock, 0, timeout) do
          {:ok, {_, _, d}} -> await(ingest(c, d), fun, timeout)
          {:error, :timeout} -> raise ExUnit.AssertionError, message: "no matching frame; log: #{inspect(Enum.take(summary(c.log), -12), limit: 40)}"
        end
    end
  end

  @doc "Throw away what is in the log and in the socket (so the next await sees only what comes after)."
  def clear(c), do: %{drain(c) | log: []}

  @doc "Read every datagram already waiting, without blocking."
  def drain(c) do
    case :gen_udp.recv(c.sock, 0, 0) do
      {:ok, {_, _, d}} -> drain(ingest(c, d))
      {:error, :timeout} -> c
    end
  end

  # a datagram: reliable messages in order (acked by the next `say`, and by an ack datagram below), then frames
  defp ingest(c, <<5, _sid::32-little, _ack::32-little, _tick::32-little, _rn::32-little, _seg, _nseg, nrel::16-little, rest::binary>>) do
    {rels, unrel} = take_rels(rest, nrel, [])

    c =
      Enum.reduce(rels, c, fn {seq, body}, c ->
        cond do
          seq < c.recv_next -> c
          seq == c.recv_next -> deliver(c, body)
          true -> %{c | ooo: Map.put(c.ooo, seq, body)}
        end
      end)

    c = drain_ooo(c)
    c = %{c | log: c.log ++ frames(unrel)}
    ack(c)
    c
  end

  defp ingest(c, _), do: c

  defp deliver(c, body), do: %{c | recv_next: c.recv_next + 1, log: c.log ++ frames(body)}

  defp drain_ooo(c) do
    case Map.pop(c.ooo, c.recv_next) do
      {nil, _} -> c
      {body, ooo} -> drain_ooo(deliver(%{c | ooo: ooo}, body))
    end
  end

  defp take_rels(rest, 0, acc), do: {Enum.reverse(acc), rest}
  defp take_rels(<<seq::32-little, len::16-little, body::binary-size(len), rest::binary>>, n, acc), do: take_rels(rest, n - 1, [{seq, body} | acc])

  defp ack(c) do
    d = <<5, c.sid::32-little, c.recv_next::32-little, 0::32, 0::32, 0, 1, 0::16-little>>
    :gen_udp.send(c.sock, {127, 0, 0, 1}, c.port, d)
  end

  def frames(<<>>), do: []
  # zero padding ends a datagram (NF_PADSEG)
  def frames(<<0>>), do: []
  def frames(<<0, 0, _::binary>>), do: []
  def frames(<<len::16-little, op, payload::binary-size(len - 1), rest::binary>>), do: [{op, payload} | frames(rest)]

  # ---- decoders for the server's frames (what web/farm.js does)

  def inv(
        <<coins::64-little, cap::16-little, used::16-little, rank, points::32-little, next::32-little, scythe, can, grace, n,
          items::binary-size(n * 5), offered::64-little>>
      ),
      do: %{
        coins: coins,
        cap: cap,
        used: used,
        rank: rank,
        points: points,
        next: next,
        scythe: scythe,
        can: can,
        grace: grace,
        items: for(<<i, c::32-little <- items>>, into: %{}, do: {i, c}),
        offered: offered
      }

  def chunk(<<cx::32-signed-little, cy::32-signed-little, n::16-little, tiles::binary-size(n * 12)>>),
    do: {cx, cy, for(<<idx, crop, stage, flags, owner::32-little, next::32-little <- tiles>>, do: {idx, crop, stage, flags, owner, next})}

  def tiles(<<tick::32-little, n::16-little, es::binary-size(n * 19)>>),
    do: {tick, for(<<tx::32-signed-little, ty::32-signed-little, crop, stage, flags, owner::32-little, next::32-little <- es>>, do: {tx, ty, crop, stage, flags, owner, next})}

  def loot(<<seq::32-little, n, items::binary-size(n * 3), points::16-little, grace>>),
    do: {seq, for(<<i, c::16-little <- items>>, do: {i, c}), points, grace}

  def sold(<<shop, coins::32-little, points::32-little, offered::64-little>>), do: %{shop: shop, coins: coins, points: points, offered: offered}

  def tick_end(<<tick::32-little, move_seq::32-little, x::float-32-little, y::float-32-little, flags, layer>>), do: %{tick: tick, move_seq: move_seq, x: x, y: y, flags: flags, layer: layer}

  def state(<<tick::32-little, n::16-little, recs::binary-size(n * 13)>>),
    do: {tick, for(<<id::32-little, x::float-32-little, y::float-32-little, flags <- recs>>, do: {id, x, y, flags})}

  def summary(log), do: Enum.map(log, fn {op, p} -> {Integer.to_string(op, 16), byte_size(p)} end)

  # ---- the world

  def player(shard_idx) do
    [{_addr, s}] = Map.to_list(:sys.get_state(Shard.name(shard_idx)).sessions) |> Enum.take(1)
    s.player
  end

  def player_session(c) do
    st = :sys.get_state(Shard.name(c.shard))
    st.sessions |> Map.values() |> Enum.find(fn s -> s.id == c.sid end)
  end

  def player_of(c), do: with(%{player: p} <- player_session(c), do: p)

  @doc "Say a message and wait until the shard has it (it is applied by the next tick)."
  def act(c, frame) do
    c = say(c, frame)
    delivered(c)
    c
  end

  @doc "Edit the farm state of the player of `c` inside its shard (a test hook)."
  def set_farm(c, fun) do
    :sys.replace_state(Shard.name(c.shard), fn st ->
      sessions =
        Map.new(st.sessions, fn {a, s} ->
          if s.id == c.sid, do: {a, %{s | player: %{s.player | farm: fun.(s.player.farm)}}}, else: {a, s}
        end)

      %{st | sessions: sessions}
    end)

    :ok
  end

  def farm_of(c), do: player_of(c).farm

  @doc "Put the player of `c` at `(x, y)` (the native player is opened again at that place)."
  def teleport(c, x, y) do
    p = player_of(c)
    :ok = ViewNif.p1_open(p.slot, c.shard, p.id, x * 1.0, y * 1.0, Farm.Clock.now())
    :ok
  end
end
