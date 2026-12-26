defmodule NetherFarm.SendNifTest do
  use ExUnit.Case, async: true

  import Bitwise

  alias NetherFarm.{SendNif, Wire}

  # the Elixir pack is the reference: the native one must make the same bytes
  defp reference(session, ack, tick, rel_next, rels, spans, te),
    do: session |> Wire.pack_tick_spans(ack, tick, rel_next, rels, spans, te) |> Enum.map(&IO.iodata_to_binary/1)

  defp check(session, ack, tick, rel_next, rels, spans, te) do
    assert SendNif.pack(session, ack, tick, rel_next, rels, spans, te) ==
             reference(session, ack, tick, rel_next, rels, spans, te)
  end

  defp rec_bin(n), do: :crypto.strong_rand_bytes(13 * n)
  defp te, do: Wire.tick_end(9, 4, 1.0, 2.0, 0, 0)

  test "empty view, no reliable messages" do
    check(1, 2, 3, 4, [], [], te())
  end

  test "empty span and zero counts" do
    check(1, 2, 3, 4, [], [{0, <<>>}], te())
    check(1, 2, 3, 4, [{5, "x"}], [{0, <<>>}, {2, rec_bin(2)}, {0, <<>>}], te())
  end

  test "datagrams that fill exactly, and one record over, with and without TICK_END room" do
    # 21 + 9 + 13 * 105 = 1395; 106 records = 1408 > 1400
    for n <- [1, 104, 105, 106, 107, 210, 211, 212, 5 * 105, 5 * 105 + 1] do
      check(1, 1, 9, 1, [], [{n, rec_bin(n)}], te())
    end

    # a reliable message that leaves exactly 0..14 bytes
    for fill <- 1300..1380 do
      check(1, 1, 9, 1, [{1, :binary.copy(<<7>>, fill - 27)}], [{3, rec_bin(3)}], te())
    end
  end

  test "many reliable messages, oversized ones, and spans cut across datagrams" do
    rels = for seq <- 1..40, do: {seq, :binary.copy(<<seq>>, 100 + seq * 13)}
    check(1, 1, 9, 41, rels, [{50, rec_bin(50)}, {300, rec_bin(300)}, {0, <<>>}, {7, rec_bin(7)}], te())
    check(1, 1, 9, 41, [{1, :binary.copy(<<1>>, 5000)}, {2, "a"}], [{3, rec_bin(3)}], te())
    check(1, 1, 9, 41, [{1, :binary.copy(<<1>>, 70_000)}], [], te())
    check(1, 1, 9, 41, [], [], :binary.copy(<<8>>, 1390))
    check(1, 1, 9, 41, [], [], :binary.copy(<<8>>, 3000))
    check(1, 1, 9, 41, [{1, ""}, {2, ""}], [], te())
  end

  test "sub-binaries as spans, and wide header fields" do
    big = rec_bin(400)
    spans = [{7, binary_part(big, 13 * 3, 13 * 7)}, {390, binary_part(big, 13 * 10, 13 * 390)}]
    check(0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFE, 0x12345678, [{0xFFFFFFFF, "hi"}], spans, te())
    # more than 255 datagrams: seg and nseg wrap like the reference's 8-bit fields
    check(1, 1, 9, 1, [], [{300 * 105, rec_bin(300 * 105)}], te())
  end

  test "random inputs" do
    :rand.seed(:exsss, {1, 2, 3})

    for _ <- 1..3000 do
      rels =
        for seq <- 1..(:rand.uniform(12) - 1)//1,
            do: {seq, :crypto.strong_rand_bytes(Enum.random([0, 1, 20, 300, 1000, 1300, 1370, 1500]))}

      spans =
        for _ <- 1..(:rand.uniform(5) - 1)//1 do
          n = Enum.random([0, 1, 2, 30, 104, 105, 106, 250, :rand.uniform(400)])
          {n, rec_bin(n)}
        end

      te = :crypto.strong_rand_bytes(Enum.random([21, 21, 21, 700, 1400]))
      check(:rand.uniform(1 <<< 32) - 1, :rand.uniform(1 <<< 32) - 1, :rand.uniform(1 <<< 32) - 1, :rand.uniform(1 <<< 32) - 1, rels, spans, te)
    end
  end

  test "bad input raises badarg" do
    assert_raise ArgumentError, fn -> SendNif.pack(1, 1, 1, 1, [{1, :nope}], [], te()) end
    assert_raise ArgumentError, fn -> SendNif.pack(1, 1, 1, 1, [], [{3, <<1, 2>>}], te()) end
  end

  test "improper or non-list spans and rels raise badarg" do
    for bad <- [:nope, [{1, rec_bin(1)} | :tail], [{1, rec_bin(1)}, :x]] do
      assert_raise ArgumentError, fn -> SendNif.pack(1, 1, 1, 1, [], bad, te()) end
    end

    assert_raise ArgumentError, fn -> SendNif.pack(1, 1, 1, 1, [{1, "a"} | :tail], [], te()) end
    assert_raise ArgumentError, fn -> SendNif.pack(1, 1, 1, 1, :nope, [], te()) end
  end

  test "a span binary must hold exactly Count records (longer or shorter is badarg)" do
    assert_raise ArgumentError, fn -> SendNif.pack(1, 1, 1, 1, [], [{2, rec_bin(3)}], te()) end
    assert_raise ArgumentError, fn -> SendNif.pack(1, 1, 1, 1, [], [{2, rec_bin(1)}], te()) end
    assert [_] = SendNif.pack(1, 1, 1, 1, [], [{2, rec_bin(2)}], te())
  end

  test "negative header integers wrap to 32 bits like the reference" do
    check(-1, -2, -3, -4, [{-5, "x"}], [{1, rec_bin(1)}], te())
    check(1 <<< 32, (1 <<< 32) + 7, -(1 <<< 31), -(1 <<< 32) - 1, [{-1, "y"}], [], te())
    assert_raise ArgumentError, fn -> SendNif.pack(1.5, 1, 1, 1, [], [], te()) end
  end

  describe "send over loopback" do
    test "the receiver gets the reference's datagrams, in a socket the shard also reads" do
      {:ok, rx} = :gen_udp.open(0, [:binary, active: false, recbuf: 1 <<< 22])
      {:ok, port} = :inet.port(rx)
      {:ok, tx} = :gen_udp.open(0, [{:inet_backend, :socket}, :binary, active: true])
      fd = SendNif.fd(tx)
      assert is_integer(fd)
      addr = SendNif.sockaddr({{127, 0, 0, 1}, port})
      assert byte_size(addr) == 16

      rels = [{1, "abc"}, {2, :binary.copy(<<2>>, 900)}]
      spans = [{300, rec_bin(300)}]
      expected = reference(7, 3, 9, 3, rels, spans, te())
      assert length(expected) > 3
      assert {n, 0, 0} = SendNif.send(fd, addr, 7, 3, 9, 3, rels, spans, te())
      assert n == length(expected)
      got = for _ <- 1..n, do: (fn -> {:ok, {_, _, d}} = :gen_udp.recv(rx, 0, 1000); d end).()
      assert got == expected
    end

    test "a send to a bad fd is reported as an error, not a crash" do
      addr = SendNif.sockaddr({{127, 0, 0, 1}, 9})
      assert {1, 0, errno} = SendNif.send(-1, addr, 1, 1, 1, 1, [], [], te())
      assert errno != 0
    end
  end

  test "sockaddr" do
    assert SendNif.sockaddr({{10, 1, 2, 3}, 0x1234}) == <<2, 0, 0x12, 0x34, 10, 1, 2, 3, 0::64>>
    assert SendNif.sockaddr({:weird, 1}) == nil
  end
end
