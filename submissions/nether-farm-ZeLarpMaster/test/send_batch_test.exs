defmodule NetherFarm.SendBatchTest do
  # The batch send (sendmmsg + UDP GSO) over real loopback sockets must deliver the same datagrams
  # as the per-datagram path (SendNif.send/9, whose bytes SendNif.pack/7 gives), up to order.
  # Not async: set_gso/1 is global.
  use ExUnit.Case, async: false

  import Bitwise

  alias NetherFarm.{SendNif, Wire}

  @ip {127, 0, 0, 1}

  setup do
    was = SendNif.gso_enabled()
    on_exit(fn -> SendNif.set_gso(was) end)

    {:ok, tx} =
      :gen_udp.open(0, [{:inet_backend, :socket}, :binary, active: false, sndbuf: 1 <<< 24])

    batch = SendNif.batch_new(1 <<< 20)
    {:ok, tx: tx, fd: SendNif.fd(tx), batch: batch}
  end

  defp sink do
    {:ok, rx} = :gen_udp.open(0, [:binary, active: false, recbuf: 1 <<< 24])
    {:ok, port} = :inet.port(rx)
    {rx, SendNif.sockaddr({@ip, port})}
  end

  defp rec_bin(n), do: :crypto.strong_rand_bytes(13 * n)
  defp te, do: Wire.tick_end(9, 4, 1.0, 2.0, 0, 0)

  defp drain(rx, acc \\ []) do
    case :gen_udp.recv(rx, 0, 300) do
      {:ok, {_, _, d}} -> drain(rx, [d | acc])
      {:error, :timeout} -> acc
    end
  end

  # a receiver that runs while the NIF sends: the kernel's receive buffer is small
  defp collect(rx), do: Task.async(fn -> drain(rx) end)

  # one viewer per sink: add them all, flush once, and compare each sink with the reference
  defp check(ctx, viewers, opts \\ []) do
    SendNif.set_gso(Keyword.get(opts, :gso, true))
    sinks = for _ <- viewers, do: sink()
    tasks = for {rx, _} <- sinks, do: collect(rx)

    expected =
      for {{rels, spans, tick_end}, i} <- Enum.with_index(viewers) do
        SendNif.pack(100 + i, 3, 9, 3, rels, spans, tick_end)
      end

    for {{rels, spans, tick_end}, {_, addr}, i} <-
          Enum.zip([viewers, sinks, Enum.with_index(viewers) |> Enum.map(&elem(&1, 1))]) do
      assert :ok =
               SendNif.batch_add(ctx.batch, ctx.fd, addr, 100 + i, 3, 9, 3, rels, spans, tick_end)
    end

    assert {n, 0, 0, calls, msgs} = SendNif.batch_flush(ctx.batch)
    assert n == expected |> Enum.map(&length/1) |> Enum.sum()

    for {{rx, _}, task, exp} <- Enum.zip([sinks, tasks, expected]) do
      got = Task.await(task)
      assert length(got) == length(exp)
      assert Enum.sort(got) == Enum.sort(exp)
      :gen_udp.close(rx)
    end

    {n, calls, msgs}
  end

  test "full segments and one short tail: one message, one syscall", ctx do
    # 300 records = 105 + 105 + 90 (+ TICK_END in the last)
    assert {3, 1, 1} = check(ctx, [{[], [{300, rec_bin(300)}], te()}])
    # without GSO: three plain messages in one sendmmsg
    assert {3, 1, 3} = check(ctx, [{[], [{300, rec_bin(300)}], te()}], gso: false)
  end

  test "vlen: N messages take ceil(N/vlen) sendmmsg calls and the same bytes arrive", ctx do
    was = SendNif.vlen()
    on_exit(fn -> SendNif.set_vlen(was) end)
    assert was == 1024
    viewers = for n <- 1..70, do: {[], [{rem(n, 5) * 20, rec_bin(rem(n, 5) * 20)}], te()}

    for {vlen, calls} <- [{1024, 1}, {32, 3}, {35, 2}, {69, 2}, {70, 1}, {1, 70}] do
      SendNif.set_vlen(vlen)
      assert SendNif.vlen() == vlen
      # check/3 compares every sink's datagrams with the reference bytes (SendNif.pack/7)
      assert {70, ^calls, 70} = check(ctx, viewers, gso: false)
    end

    assert_raise ArgumentError, fn -> SendNif.set_vlen(0) end
    assert_raise ArgumentError, fn -> SendNif.set_vlen(1025) end
    assert SendNif.vlen() == 1
  end

  test "mtu_discover: the socket option reads back as set", ctx do
    # a UDP socket starts at IP_PMTUDISC_WANT (1) or DONT (0), depending on the sysctl
    assert {:ok, before} = SendNif.mtu_discover(ctx.fd, -1)
    assert before in 0..1
    assert {:ok, 2} = SendNif.mtu_discover(ctx.fd, 2)
    assert {:ok, 2} = SendNif.mtu_discover(ctx.fd, -1)
    # the datagrams still go out with DF set
    assert {1, 1, 1} = check(ctx, [{[], [], te()}])
    assert {:ok, ^before} = SendNif.mtu_discover(ctx.fd, before)
    assert {:error, _} = SendNif.mtu_discover(-1, 2)
  end

  test "NF_WORKERS parsing" do
    n = System.schedulers_online()
    assert NetherFarm.Pool.worker_count(nil) == n
    assert NetherFarm.Pool.worker_count("") == n
    assert NetherFarm.Pool.worker_count("1") == 1
    assert NetherFarm.Pool.worker_count("64") == 64
    assert NetherFarm.Pool.worker_count("0") == n
    assert NetherFarm.Pool.worker_count("65") == n
    assert NetherFarm.Pool.worker_count("x8") == n
    assert NetherFarm.Pool.worker_count("8 ") == n
  end

  test "an empty viewer is one plain datagram", ctx do
    assert {1, 1, 1} = check(ctx, [{[], [], te()}])
    assert {1, 1, 1} = check(ctx, [{[], [], te()}], gso: false)
  end

  test "TICK_END that does not fit goes in its own short last segment", ctx do
    # 210 records fill two datagrams of 1395 exactly; TICK_END (21 bytes) follows in a third
    assert {3, 1, 1} = check(ctx, [{[], [{210, rec_bin(210)}], te()}])
  end

  test "a reliable burst: extra plain messages next to the GSO bundle", ctx do
    rels = for seq <- 1..40, do: {seq, :binary.copy(<<seq>>, 100 + seq * 13)}
    spans = [{50, rec_bin(50)}, {300, rec_bin(300)}, {0, <<>>}, {7, rec_bin(7)}]
    {n, _calls, msgs} = check(ctx, [{rels, spans, te()}])
    assert n > 10
    assert msgs < n
    check(ctx, [{rels, spans, te()}], gso: false)
    check(ctx, [{[{1, :binary.copy(<<1>>, 5000)}, {2, "a"}], [{3, rec_bin(3)}], te()}])
  end

  test "more than 42 segments, and more than 64 KB, split into several bundles", ctx do
    # 100 datagrams of 1395: the bundle limit is 65507 / 1395 = 46 segments
    assert {n, 1, msgs} = check(ctx, [{[], [{100 * 105 - 20, rec_bin(100 * 105 - 20)}], te()}])
    assert n == 100
    assert msgs == 3

    # exactly 46 full datagrams and a trailer: the trailer does not fit the bundle
    assert {47, _, 2} = check(ctx, [{[], [{46 * 105, rec_bin(46 * 105)}], te()}])
    assert {46, _, 1} = check(ctx, [{[], [{45 * 105 + 50, rec_bin(45 * 105 + 50)}], te()}])
  end

  test "a reliable message bigger than the arena and than a datagram", ctx do
    # 1 MB arena, 2 MB message: the batch grows (the datagram itself is refused by the kernel as
    # too big, in both paths: the other datagrams still arrive)
    SendNif.set_gso(true)
    {rx, addr} = sink()
    big = [{1, :binary.copy(<<1>>, 2_000_000)}]

    assert :ok =
             SendNif.batch_add(ctx.batch, ctx.fd, addr, 1, 1, 1, 1, big, [{3, rec_bin(3)}], te())

    assert {2, 0, errno, _, _} = SendNif.batch_flush(ctx.batch)
    assert errno != 0
    assert [_] = drain(rx)
    # and the batch still works
    assert {1, 1, 1} = check(ctx, [{[], [], te()}])
  end

  test "several viewers in a batch, one socket: the datagrams reach the right sinks", ctx do
    viewers =
      for n <- [0, 1, 30, 105, 106, 250, 400, 7, 0, 211] do
        {[{1, "hello"}], [{n, rec_bin(n)}], te()}
      end

    check(ctx, viewers)
    check(ctx, viewers, gso: false)
  end

  test "a batch bigger than its scratch flushes itself, and a change of fd too", ctx do
    {rx, addr} = sink()
    small = SendNif.batch_new(65_536)
    spans = [{2000, rec_bin(2000)}]
    expected = SendNif.pack(1, 1, 1, 1, [], spans, te())
    k = 8

    for _ <- 1..k,
        do: assert(:ok = SendNif.batch_add(small, ctx.fd, addr, 1, 1, 1, 1, [], spans, te()))

    {:ok, tx2} = :gen_udp.open(0, [{:inet_backend, :socket}, :binary, active: false])
    assert :ok = SendNif.batch_add(small, SendNif.fd(tx2), addr, 1, 1, 1, 1, [], spans, te())
    assert {n, 0, 0, calls, _msgs} = SendNif.batch_flush(small)
    assert n == (k + 1) * length(expected)
    # several flushes happened by themselves
    assert calls >= 3
    got = drain(rx)
    assert length(got) == n
    assert Enum.all?(got, &(&1 in expected))
    assert Enum.sort(Enum.uniq(got)) == Enum.sort(Enum.uniq(expected))
  end

  test "a kernel that refuses UDP_SEGMENT: fall back to plain datagrams for good", ctx do
    SendNif.set_gso(true)
    # SO_NO_CHECK makes the kernel answer EIO to a GSO send
    :ok = :inet.setopts(ctx.tx, [{:raw, 1, 11, <<1::native-32>>}])
    {rx, addr} = sink()
    spans = [{400, rec_bin(400)}]
    expected = SendNif.pack(1, 1, 1, 1, [], spans, te())
    assert :ok = SendNif.batch_add(ctx.batch, ctx.fd, addr, 1, 1, 1, 1, [], spans, te())
    assert :ok = SendNif.batch_add(ctx.batch, ctx.fd, addr, 1, 1, 1, 1, [], spans, te())
    assert {n, 0, 0, _, _} = SendNif.batch_flush(ctx.batch)
    assert n == 2 * length(expected)
    got = drain(rx)
    assert Enum.sort(got) == Enum.sort(expected ++ expected)
    assert SendNif.gso_enabled() == false
    # the next batch is plain
    assert :ok = SendNif.batch_add(ctx.batch, ctx.fd, addr, 1, 1, 1, 1, [], spans, te())
    assert {n, 0, 0, 1, msgs} = SendNif.batch_flush(ctx.batch)
    assert msgs == n
  end

  test "a send the kernel refuses is counted as an error and the batch goes on", ctx do
    {rx, addr} = sink()
    spans = [{400, rec_bin(400)}]
    assert :ok = SendNif.batch_add(ctx.batch, -1, addr, 1, 1, 1, 1, [], spans, te())
    assert :ok = SendNif.batch_add(ctx.batch, -1, addr, 1, 1, 1, 1, [], spans, te())
    assert {n, 0, errno, _, _} = SendNif.batch_flush(ctx.batch)
    assert n == 8
    assert errno != 0
    assert drain(rx) == []
    assert {4, 1, 1} = check(ctx, [{[], [{400, rec_bin(400)}], te()}])
  end

  test "bad input raises badarg and leaves the batch usable", ctx do
    {rx, addr} = sink()

    assert_raise ArgumentError, fn ->
      SendNif.batch_add(ctx.batch, ctx.fd, addr, 1, 1, 1, 1, [{1, :nope}], [], te())
    end

    assert_raise ArgumentError, fn ->
      SendNif.batch_add(ctx.batch, ctx.fd, addr, 1, 1, 1, 1, [], [{3, <<1, 2>>}], te())
    end

    assert_raise ArgumentError, fn ->
      SendNif.batch_add(make_ref(), ctx.fd, addr, 1, 1, 1, 1, [], [], te())
    end

    assert_raise ArgumentError, fn ->
      SendNif.batch_add(ctx.batch, ctx.fd, <<1, 2>>, 1, 1, 1, 1, [], [], te())
    end

    assert :ok = SendNif.batch_add(ctx.batch, ctx.fd, addr, 1, 1, 1, 1, [], [], te())
    assert {1, 0, 0, 1, 1} = SendNif.batch_flush(ctx.batch)
    assert [_] = drain(rx)
    assert {0, 0, 0, 0, 0} = SendNif.batch_flush(ctx.batch)
  end

  test "random viewers, GSO on and off", ctx do
    :rand.seed(:exsss, {4, 5, 6})

    for round <- 1..40 do
      viewers =
        for _ <- 1..:rand.uniform(6) do
          rels =
            for seq <- 1..(:rand.uniform(6) - 1)//1,
                do:
                  {seq, :crypto.strong_rand_bytes(Enum.random([0, 1, 20, 300, 1000, 1300, 1370]))}

          spans =
            for _ <- 1..(:rand.uniform(4) - 1)//1 do
              n = Enum.random([0, 1, 30, 104, 105, 106, 250, :rand.uniform(700)])
              {n, rec_bin(n)}
            end

          {rels, spans, :crypto.strong_rand_bytes(Enum.random([21, 21, 21, 700, 1400]))}
        end

      check(ctx, viewers, gso: rem(round, 2) == 0)
    end
  end
end
