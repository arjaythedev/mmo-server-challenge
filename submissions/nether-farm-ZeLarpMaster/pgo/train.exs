# Training run for the profile-guided build (build.sh): the real shards, snapshot and phases on loopback
# sockets of the kernel's choosing, driven tick by tick (no clock, no fixed port, no network) with a few
# hundred scripted clients: a dense crowd around one spot and a scattered rest, all walking. Its only job is to
# make the C hot paths (view, grid build, session pack and send, phase 1, receive drain) run the way they do live.
# Env: PGO_CLIENTS (default 700), PGO_TICKS (default 80), PGO_SEED (default 4242).
alias NetherFarm.{Farm, Shard, Snapshot, ViewNif, Wire}

t0 = System.monotonic_time(:millisecond)
n = String.to_integer(System.get_env("PGO_CLIENTS", "700"))
ticks = String.to_integer(System.get_env("PGO_TICKS", "80"))
:rand.seed(:exsss, {String.to_integer(System.get_env("PGO_SEED", "4242")), 7, 11})
for {k, v} <- [{"NF_RXDRAIN", "1"}, {"NF_RXC", "1"}, {"NF_DF", "1"}, {"NF_VLEN", "64"}], do: System.put_env(k, v)

:persistent_term.put({NetherFarm, :drops}, :counters.new(7, [:write_concurrency]))
:persistent_term.put({NetherFarm, :rx}, :atomics.new(3, []))
terrain = NetherFarm.Terrain.open()
Farm.Clock.start()
Farm.Offerings.start()
shards = for i <- 0..(NetherFarm.Config.shards() - 1), do: Supervisor.child_spec({Shard, idx: i, port: 0, terrain: terrain}, id: {Shard, i})
stripes = for i <- 0..(Farm.Stripe.count() - 1), do: Supervisor.child_spec({Farm.Stripe, idx: i}, id: {Farm.Stripe, i})
{:ok, _} = Supervisor.start_link([Snapshot, NetherFarm.Pool, NetherFarm.Chat, NetherFarm.Announce] ++ stripes ++ shards, strategy: :one_for_one)
Farm.Clock.set(100)

ports = for i <- 0..15, do: elem(:inet.port(:sys.get_state(Shard.name(i)).sock), 1)
pids = for name <- Shard.names(), do: Process.whereis(name)
ip = {127, 0, 0, 1}

tick = fn ->
  t = Farm.Clock.now() + 1
  Farm.Clock.set(t)
  Snapshot.clear()
  for p <- pids, do: send(p, {:phase1, t, 5000.0, 5000.0, self()})
  for _ <- pids do receive do {:done, 1, _, ^t, _} -> :ok after 10_000 -> raise "phase 1 stuck" end end
  for p <- pids, do: send(p, {:build, t, self()})
  blobs = for _ <- pids, into: %{} do receive do {:done, :build, i, ^t, b} -> {i, b} after 10_000 -> raise "build stuck" end end
  tables = List.to_tuple(for i <- 0..15, do: Map.fetch!(blobs, i))
  for p <- pids, do: send(p, {:phase2, t, self(), tables})
  for _ <- pids do receive do {:done, 2, _, ^t, _} -> :ok after 10_000 -> raise "phase 2 stuck" end end
end

# the kernel queues a datagram before the shard reads it at the next tick: one tick per handshake step
cs = for k <- 0..(n - 1) do
  {:ok, s} = :gen_udp.open(0, [:binary, active: false, recbuf: 1_000_000])
  %{sock: s, port: Enum.at(ports, rem(k, 16)), nonce: :rand.uniform(0xFFFFFFFFFFFF), recv_next: 1, seq: 1, ooo: MapSet.new()}
end
send_all = fn cs, f -> for c <- cs, do: :gen_udp.send(c.sock, ip, c.port, f.(c)) end
recv1 = fn c -> case :gen_udp.recv(c.sock, 0, 1000) do {:ok, {_, _, d}} -> d; _ -> raise "handshake lost" end end
Process.sleep(20)
send_all.(cs, fn c -> <<1, c.nonce::64-little, 0::size(8 * 23)>> end); Process.sleep(50); tick.()
cs = for c <- cs do <<2, _::64, cookie::64-little>> = recv1.(c); Map.put(c, :cookie, cookie) end
send_all.(cs, fn c -> <<3, c.nonce::64-little, c.cookie::64-little>> end); Process.sleep(50); tick.()
cs = for c <- cs do <<4, _::64, sid::32-little>> = recv1.(c); Map.put(c, :sid, sid) end

dgram = fn c, frames ->
  <<5, c.sid::32-little, c.recv_next::32-little, 0::32, 0::32, 0, 1, 1::16-little, c.seq::32-little, byte_size(frames)::16-little, frames::binary>>
end
cs = for c <- cs do
  :gen_udp.send(c.sock, ip, c.port, dgram.(c, Wire.hello_frame("t#{c.sid}")))
  %{c | seq: 2}
end
Process.sleep(50); tick.(); tick.()

# the clients are put where the crowd is: 60% within 130 of one spot (some ticks later another one), the rest anywhere
by_sid = for i <- 0..15, {_, s} <- :sys.get_state(Shard.name(i)).sessions, into: %{}, do: {s.id, {i, s.player}}
spot = fn {x, y}, r ->
  a = :rand.uniform() * 6.2831853; d = r * :math.sqrt(:rand.uniform())
  {x + d * :math.cos(a), y + d * :math.sin(a)}
end
for {c, k} <- Enum.with_index(cs), {i, p} = by_sid[c.sid] do
  {x, y} = if k < n * 0.6, do: spot.({5000.0, 5000.0}, 130.0), else: {:rand.uniform() * 9000 + 500.0, :rand.uniform() * 9000 + 500.0}
  :ok = ViewNif.p1_open(p.slot, i, p.id, Float.round(x, 2) * 1.0, Float.round(y, 2) * 1.0, Farm.Clock.now())
end

# reads what the server sent (acks keep the reliable queue short and the sessions alive)
pump = fn c ->
  case :gen_udp.recv(c.sock, 0, 0) do
    {:ok, {_, _, <<5, _::binary-size(16), _seg, _nseg, nrel::16-little, rest::binary>>}} ->
      ooo = Enum.reduce(1..nrel//1, {c.ooo, rest}, fn _, {o, <<seq::32-little, len::16-little, _::binary-size(len), r::binary>>} -> {MapSet.put(o, seq), r} end) |> elem(0)
      {rn, ooo} = Stream.iterate(c.recv_next, &(&1 + 1)) |> Enum.reduce_while({c.recv_next, ooo}, fn q, {_, o} -> if MapSet.member?(o, q), do: {:cont, {q + 1, MapSet.delete(o, q)}}, else: {:halt, {q, o}} end)
      %{c | recv_next: rn, ooo: ooo}
    _ -> c
  end
end
drain = fn c -> Enum.reduce(1..4, c, fn _, c -> pump.(c) end) end

cs =
  Enum.reduce(1..ticks, cs, fn t, cs ->
    cs = for c <- cs do
      a = :rand.uniform() * 6.2831853
      :gen_udp.send(c.sock, ip, c.port, dgram.(c, Wire.move_frame(c.seq, :math.cos(a), :math.sin(a))))
      %{c | seq: c.seq + 1}
    end
    # a few joiners-in-place: the crowd shifts to the other spot for the second half
    if t == div(ticks, 2), do: for {c, k} <- Enum.with_index(cs), k < n * 0.3, {i, p} = by_sid[c.sid], do: (
      {x, y} = spot.({2500.0, 7000.0}, 120.0)
      ViewNif.p1_open(p.slot, i, p.id, Float.round(x, 2) * 1.0, Float.round(y, 2) * 1.0, Farm.Clock.now()))
    Process.sleep(2)
    tick.()
    Enum.map(cs, drain)
  end)

IO.puts("pgo train: #{n} clients, #{ticks} ticks done in #{div(System.monotonic_time(:millisecond) - t0, 1000)} s")
System.halt(0)
