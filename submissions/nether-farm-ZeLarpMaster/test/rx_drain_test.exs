defmodule NetherFarm.RxDrainTest do
  use ExUnit.Case, async: true

  alias NetherFarm.{SendNif, Session, Shard, Terrain, Wire}

  # a passive loopback socket on a free port, with its fd, and a sender socket
  defp pair do
    {:ok, rx} =
      :gen_udp.open(0, [
        {:inet_backend, :socket},
        :binary,
        active: false,
        ip: {127, 0, 0, 1},
        recbuf: 4_000_000
      ])

    {:ok, port} = :inet.port(rx)
    {:ok, tx} = :gen_udp.open(0, [:binary, active: false, ip: {127, 0, 0, 1}])
    {:ok, txport} = :inet.port(tx)
    {rx, SendNif.fd(rx), port, tx, txport}
  end

  # the blob as `[{ip, port, data}]`
  defp unpack(blob),
    do:
      for(<<a, b, c, d, port::16, len::16-little, data::binary-size(len) <- blob>>,
        do: {{a, b, c, d}, port, data}
      )

  # a datagram has left the sender; wait until loopback has queued it
  defp settle, do: Process.sleep(30)

  test "an empty queue is {0, <<>>, 0} (EAGAIN is not an error)" do
    {_rx, fd, _, _, _} = pair()
    assert SendNif.rx_drain(fd, 100) == {0, <<>>, 0}
  end

  test "datagrams come out in order with the sender's address and port" do
    {_rx, fd, port, tx, txport} = pair()
    for i <- 1..5, do: :ok = :gen_udp.send(tx, {127, 0, 0, 1}, port, <<i, "payload", i>>)
    settle()
    {5, blob, 0} = SendNif.rx_drain(fd, 100)
    assert unpack(blob) == for(i <- 1..5, do: {{127, 0, 0, 1}, txport, <<i, "payload", i>>})
    assert SendNif.rx_drain(fd, 100) == {0, <<>>, 0}
  end

  test "a 1,400-byte datagram, an empty one and a one-byte one" do
    {_rx, fd, port, tx, _} = pair()
    big = :crypto.strong_rand_bytes(1400)
    for d <- [big, <<>>, <<7>>], do: :ok = :gen_udp.send(tx, {127, 0, 0, 1}, port, d)
    settle()
    {3, blob, 0} = SendNif.rx_drain(fd, 100)
    assert for({_, _, d} <- unpack(blob), do: d) == [big, <<>>, <<7>>]
  end

  test "a datagram past the slot size is cut to it (2,048 bytes)" do
    {_rx, fd, port, tx, _} = pair()
    big = :crypto.strong_rand_bytes(3000)
    :ok = :gen_udp.send(tx, {127, 0, 0, 1}, port, big)
    :ok = :gen_udp.send(tx, {127, 0, 0, 1}, port, "after")
    settle()
    {2, blob, 0} = SendNif.rx_drain(fd, 100)
    assert [{_, _, cut}, {_, _, "after"}] = unpack(blob)
    assert cut == binary_part(big, 0, 2048)
  end

  test "more datagrams than one recvmmsg batch (64), and Max cuts the drain" do
    {_rx, fd, port, tx, _} = pair()
    for i <- 1..300, do: :ok = :gen_udp.send(tx, {127, 0, 0, 1}, port, <<i::32>>)
    settle()
    {70, blob1, 0} = SendNif.rx_drain(fd, 70)
    {230, blob2, 0} = SendNif.rx_drain(fd, 1000)
    got = for {_, _, <<i::32>>} <- unpack(blob1) ++ unpack(blob2), do: i
    assert got == Enum.to_list(1..300)
    assert SendNif.rx_drain(fd, 1000) == {0, <<>>, 0}
  end

  test "bad arguments" do
    {_rx, fd, _, _, _} = pair()
    assert_raise ArgumentError, fn -> SendNif.rx_drain(fd, 0) end
    assert_raise ArgumentError, fn -> SendNif.rx_drain(:x, 5) end
    # an invalid fd: an errno, nothing read
    assert {0, <<>>, errno} = SendNif.rx_drain(9999, 5)
    assert errno != 0
  end

  # ---- differential: the same recorded stream through active gen_udp and through the drain

  defp rel(seq, frames), do: {seq, IO.iodata_to_binary(frames)}

  defp stream(session) do
    data = fn ack, rels ->
      body =
        for {seq, b} <- rels,
            into: <<>>,
            do: <<seq::32-little, byte_size(b)::16-little, b::binary>>

      <<5, session::32-little, ack::32-little, 0::32, 0::32, 0, 1, length(rels)::16-little,
        body::binary>>
    end

    mv = fn n -> Wire.move_frame(n, 0.5, -1.0) end

    [
      <<1, 42::64-little, 0::size(23 * 8)>>,
      <<3, 42::64-little, 7::64-little>>,
      data.(3, [rel(1, Wire.hello_frame("ann"))]),
      data.(3, [rel(3, mv.(3)), rel(4, Wire.use_frame(9))]),
      # an out-of-order one, then a resend of it
      data.(4, [rel(2, mv.(2))]),
      data.(4, [rel(2, mv.(2))]),
      <<9, 9, 9>>,
      <<>>,
      data.(5, [rel(5, Wire.layer_frame(3, 2)), rel(6, <<1::16-little, 0x55>>)]),
      <<6, session::32-little>>
    ]
  end

  # what the shard does to a data datagram, as pure functions
  defp apply_stream(datagrams) do
    s0 = Session.new(77, {{127, 0, 0, 1}, 5000}, 42, 0)

    Enum.map_reduce(datagrams, s0, fn {_ip, _port, d}, s ->
      case Wire.parse_datagram(d) do
        {:data, 77, ack, rels} ->
          s = Session.on_data(s, rels, 1)
          {{:data, ack, s.inbox, s.recv_next, s.dead}, s}

        other ->
          {other, s}
      end
    end)
  end

  test "the same stream through active gen_udp and through the drain gives the same datagrams and session results" do
    {:ok, a} = :gen_udp.open(0, [:binary, active: true, ip: {127, 0, 0, 1}])
    {:ok, aport} = :inet.port(a)
    {_rx, fd, dport, tx, txport} = pair()
    {:ok, atx} = :gen_udp.open(0, [:binary, active: false, ip: {127, 0, 0, 1}])
    {:ok, atxport} = :inet.port(atx)

    list = stream(77)
    for d <- list, do: :ok = :gen_udp.send(atx, {127, 0, 0, 1}, aport, d)
    for d <- list, do: :ok = :gen_udp.send(tx, {127, 0, 0, 1}, dport, d)
    settle()

    old =
      for _ <- list do
        assert_receive {:udp, ^a, ip, port, d}, 1000
        {ip, port, d}
      end

    {n, blob, 0} = SendNif.rx_drain(fd, 100)
    new = unpack(blob)
    assert n == length(list)
    assert Enum.map(old, &elem(&1, 2)) == Enum.map(new, &elem(&1, 2))
    assert Enum.all?(old, &(elem(&1, 0) == {127, 0, 0, 1} and elem(&1, 1) == atxport))
    assert Enum.all?(new, &(elem(&1, 0) == {127, 0, 0, 1} and elem(&1, 1) == txport))

    {res_old, s_old} = apply_stream(old)
    {res_new, s_new} = apply_stream(new)
    assert res_old == res_new
    assert s_old == s_new
    # the stream really exercised the lane: the malformed message killed the session
    assert s_new.dead == :malformed
  end

  # ---- a real shard with the drain: nothing happens until a phase message, then it is all handled

  defp start_shard(opts) do
    pid =
      start_supervised!({Shard, [idx: 5, port: 0, terrain: Terrain.open()] ++ opts ++ [rxc: false]},
        id: make_ref()
      )

    {:ok, port} = :inet.port(:sys.get_state(pid).sock)
    {pid, port}
  end

  test "a shard with rxdrain answers a handshake at the next phase 1 and phase 2 end, not before" do
    {pid, port} = start_shard(rxdrain: true)
    {:ok, c} = :gen_udp.open(0, [:binary, active: false, ip: {127, 0, 0, 1}])
    refute :sys.get_state(pid).rx == nil
    :ok = :gen_udp.send(c, {127, 0, 0, 1}, port, <<1, 5::64-little, 0::size(23 * 8)>>)
    # no tick: no answer
    assert {:error, :timeout} = :gen_udp.recv(c, 0, 150)
    send(pid, {:phase1, 1, 0.0, 0.0, self()})
    assert {:ok, {_, _, <<2, 5::64-little, cookie::64-little>>}} = :gen_udp.recv(c, 0, 1000)
    assert_receive {:done, 1, 5, 1, 0}, 1000

    :ok = :gen_udp.send(c, {127, 0, 0, 1}, port, <<3, 5::64-little, cookie::64-little>>)
    settle()
    # phase 2 ends with a drain too: the CONNECT is answered there
    send(pid, {:phase2, 1, self(), {}})
    assert {:ok, {_, _, <<4, 5::64-little, sid::32-little>>}} = :gen_udp.recv(c, 0, 1000)
    assert_receive {:done, 2, 5, 1, 0}, 1000
    assert map_size(:sys.get_state(pid).sessions) == 1

    # a DATA datagram with HELLO is parsed at the next drain (here the end of a phase 2): it waits in the inbox
    body = Wire.hello_frame("ann")
    d = <<5, sid::32-little, 0::32, 0::32, 0::32, 0, 1, 1::16-little, 1::32-little, byte_size(body)::16-little, body::binary>>
    :ok = :gen_udp.send(c, {127, 0, 0, 1}, port, d)
    settle()
    send(pid, {:phase2, 2, self(), {}})
    assert_receive {:done, 2, 5, 2, 0}, 1000
    assert [%Session{inbox: [{:hello, "ann"}], recv_next: 2}] = Map.values(:sys.get_state(pid).sessions)
  end

  test "a shard without rxdrain still takes datagrams as messages (the default)" do
    {pid, port} = start_shard(rxdrain: false)
    {:ok, c} = :gen_udp.open(0, [:binary, active: false, ip: {127, 0, 0, 1}])
    assert :sys.get_state(pid).rx == nil
    :ok = :gen_udp.send(c, {127, 0, 0, 1}, port, <<1, 5::64-little, 0::size(23 * 8)>>)
    assert {:ok, {_, _, <<2, 5::64-little, _::64-little>>}} = :gen_udp.recv(c, 0, 1000)
  end
end
