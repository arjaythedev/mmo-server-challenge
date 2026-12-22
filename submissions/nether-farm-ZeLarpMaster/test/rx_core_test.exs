defmodule NetherFarm.RxCoreTest do
  # The receive fast path's native part (c_src/rx_core.c): the address table, what C handles, every reason it
  # declines, who holds a session's reliable lane, and the drain on a real socket. No shard here (see
  # rx_shard_test.exs): the datagrams go through `ViewNif.rx_feed/3`, the step `rx_drain/5` runs on each one.
  # Not async: the slots and the tables are shared.
  use ExUnit.Case, async: false

  alias NetherFarm.{SendNif, ViewNif, Wire}

  @scale String.to_integer(System.get_env("ROUNDS", "1"))
  @shard 9
  # codes of rx_core.c
  @move 0
  @ack 1
  @kind 2
  @addr 3
  @sid 4
  @slow 5
  @nrel 6
  @shape 7
  @seq 8
  @nan 9

  # the slots these tests open (their native sessions are closed afterwards; p1_reset does the rest)
  @slots Enum.concat(20_000..22_999, 30_000..30_499)

  setup do
    ViewNif.p1_reset()

    on_exit(fn ->
      for slot <- @slots, do: ViewNif.sess_close(slot)
      ViewNif.p1_reset()
    end)

    :ok
  end

  # ------------------------------------------------------------------ helpers

  defp peer(n), do: {{10, 7, div(n, 250), rem(n, 250) + 1}, 20_000 + rem(n * 7, 40_000)}

  # a joined player in `slot`: native session, native player, registered; C holds its lane from `rn` unless `lane: :elixir`
  defp open(slot, addr, sid, opts \\ []) do
    rn = Keyword.get(opts, :rn, 1)
    shard = Keyword.get(opts, :shard, @shard)
    :ok = ViewNif.sess_open(slot, slot + 1, SendNif.sockaddr(addr), sid, rn)
    :ok = ViewNif.p1_open(slot, shard, slot + 1, 100.0, 100.0, 0)
    assert ViewNif.rx_open(slot, shard)

    if Keyword.get(opts, :lane, :c) == :c,
      do: :ok = ViewNif.rx_resume(<<slot::16-little, rn::32-little>>)

    :ok
  end

  defp close(slot) do
    ViewNif.p1_close(slot)
    ViewNif.sess_close(slot)
  end

  defp data(sid, ack, rels, tail \\ <<>>) do
    body =
      for {seq, b} <- rels, into: <<>>, do: <<seq::32-little, byte_size(b)::16-little, b::binary>>

    <<5, sid::32-little, ack::32-little, 0::32, 0::32, 0, 1, length(rels)::16-little,
      body::binary, tail::binary>>
  end

  defp move(sid, seq, mseq, dx, dy, tail \\ <<>>),
    do: data(sid, 1, [{seq, Wire.move_frame(mseq, dx, dy)}], tail)

  # a MOVE datagram with raw f32 bits (NaN and the infinities cannot be written as Elixir floats)
  defp move_bits(sid, seq, mseq, dxb, dyb),
    do:
      data(sid, 1, [
        {seq, <<13::16-little, 0x02, mseq::32-little, dxb::32-little, dyb::32-little>>}
      ])

  defp entry({{a, b, c, d}, port}, dgram),
    do: <<a, b, c, d, port::16, byte_size(dgram)::16-little, dgram::binary>>

  # `[{addr, datagram}]` through the fast path: the codes, and the declined ones as `[{addr, rn, datagram}]`
  defp feed(list, now \\ 1000, shard \\ @shard) do
    {codes, declined} =
      ViewNif.rx_feed(shard, now, for({a, d} <- list, into: <<>>, do: entry(a, d)))

    {:binary.bin_to_list(codes), unpack(declined)}
  end

  defp unpack(blob),
    do:
      for(
        <<a, b, c, d, port::16, len::16-little, rn::32-little, dgram::binary-size(len) <- blob>>,
        do: {{{a, b, c, d}, port}, rn, dgram}
      )

  defp one(addr, dgram, now \\ 1000) do
    {[code], declined} = feed([{addr, dgram}], now)
    {code, declined}
  end

  # ------------------------------------------------------------------ the table

  test "the address table against a map: insert, find, remove, growth, collisions, reuse" do
    :rand.seed(:exsss, {7, 8, 9})
    n = 3000
    base = 20_000
    # two shards: the same address may live on both
    {model, _} =
      Enum.reduce(1..(4000 * @scale), {%{}, %{}}, fn _, {model, by_slot} ->
        slot = base + :rand.uniform(n) - 1

        case by_slot do
          %{^slot => {shard, addr}} ->
            # the player goes: its address is free again
            close(slot)
            assert ViewNif.rx_peek(slot) == :off
            assert ViewNif.rx_find(shard, SendNif.sockaddr(addr)) == nil
            {Map.delete(model, {shard, addr}), Map.delete(by_slot, slot)}

          _ ->
            shard = Enum.random([@shard, @shard + 1])
            addr = peer(:rand.uniform(n * 2))

            if is_map_key(model, {shard, addr}) do
              {model, by_slot}
            else
              open(slot, addr, slot * 3 + 1, shard: shard)
              assert ViewNif.rx_find(shard, SendNif.sockaddr(addr)) == {slot, slot * 3 + 1}
              {Map.put(model, {shard, addr}, slot), Map.put(by_slot, slot, {shard, addr})}
            end
        end
      end)

    # every entry is found, every other address is not, the counts are the map's
    for shard <- [@shard, @shard + 1] do
      mine = for {{^shard, addr}, slot} <- model, do: {addr, slot}
      {cap, count} = ViewNif.rx_tab(shard)
      assert count == length(mine)
      assert cap >= 2 * count and Bitwise.band(cap, cap - 1) == 0

      for {addr, slot} <- mine,
          do: assert(ViewNif.rx_find(shard, SendNif.sockaddr(addr)) == {slot, slot * 3 + 1})

      for i <- 1..(n * 2),
          addr = peer(i),
          not is_map_key(model, {shard, addr}),
          do: assert(ViewNif.rx_find(shard, SendNif.sockaddr(addr)) == nil)
    end

    assert map_size(model) > 500

    # and the datagrams follow the table: a MOVE of each registered session is handled, on its own shard only
    for {{shard, addr}, slot} <- Enum.take(model, 200) do
      assert {[@move], []} = feed([{addr, move(slot * 3 + 1, 1, 5, 1.0, 0.0)}], 1000, shard)
      other = if shard == @shard, do: @shard + 1, else: @shard

      unless is_map_key(model, {other, addr}),
        do:
          assert({[@addr], [_]} = feed([{addr, move(slot * 3 + 1, 2, 6, 1.0, 0.0)}], 1000, other))
    end

    ViewNif.p1_reset()
    assert ViewNif.rx_tab(@shard) |> elem(1) == 0
    assert ViewNif.rx_peek(base) == :off
  end

  test "the player's end frees its address; a slot and an address are reused" do
    a = peer(1)
    b = peer(2)
    open(30_001, a, 111)
    assert {@move, []} = one(a, move(111, 1, 1, 1.0, 0.0))
    close(30_001)
    assert ViewNif.rx_peek(30_001) == :off
    assert {@addr, [{^a, 0, _}]} = one(a, move(111, 2, 2, 1.0, 0.0))

    # the slot again, another peer and session: the old address stays unknown, the old session id too
    open(30_001, b, 222, rn: 5)
    assert {@addr, _} = one(a, move(111, 2, 2, 1.0, 0.0))
    assert {@sid, [{^b, 0, _}]} = one(b, move(111, 5, 2, 1.0, 0.0))
    assert {@move, []} = one(b, move(222, 5, 2, 1.0, 0.0))
    assert {6, 1000, false, @shard} = ViewNif.rx_peek(30_001)

    # the address again, for another slot (the first player gone)
    close(30_001)
    open(30_002, b, 333)
    assert ViewNif.rx_find(@shard, SendNif.sockaddr(b)) == {30_002, 333}
    assert {@sid, _} = one(b, move(222, 6, 3, 1.0, 0.0))
    assert {@move, []} = one(b, move(333, 1, 3, 1.0, 0.0))

    # two players registered at one address (the shard never does it: it drops the old session first): the newest has it
    open(30_003, b, 444)
    assert ViewNif.rx_find(@shard, SendNif.sockaddr(b)) == {30_003, 444}
    assert ViewNif.rx_peek(30_002) == :off
    assert ViewNif.rx_tab(@shard) |> elem(1) == 1
    # the old one's end must not take the newest's entry away
    close(30_002)
    assert ViewNif.rx_find(@shard, SendNif.sockaddr(b)) == {30_003, 444}

    # a player opened again in its slot (a test's teleport) is not registered any more
    :ok = ViewNif.p1_open(30_003, @shard, 30_004, 5.0, 5.0, 0)
    assert ViewNif.rx_peek(30_003) == :off
    assert ViewNif.rx_find(@shard, SendNif.sockaddr(b)) == nil
  end

  test "rx_open refuses what it cannot serve" do
    a = peer(3)
    # no native player
    :ok = ViewNif.sess_open(30_010, 7, SendNif.sockaddr(a), 5, 1)
    refute ViewNif.rx_open(30_010, @shard)
    # a player of another shard
    :ok = ViewNif.p1_open(30_010, @shard + 2, 7, 1.0, 1.0, 0)
    refute ViewNif.rx_open(30_010, @shard)
    assert ViewNif.rx_open(30_010, @shard + 2)
    # no native session
    ViewNif.sess_close(30_010)
    refute ViewNif.rx_open(30_010, @shard + 2)
    assert ViewNif.rx_peek(30_010) == :off
    # a peer that is not IPv4 (family 10)
    :ok = ViewNif.sess_open(30_010, 7, <<10::native-16, 0::size(14 * 8)>>, 5, 1)
    refute ViewNif.rx_open(30_010, @shard + 2)
    assert ViewNif.rx_tab(@shard + 2) |> elem(1) == 0
    assert_raise ArgumentError, fn -> ViewNif.rx_open(30_010, 64) end
    assert_raise ArgumentError, fn -> ViewNif.rx_open(65_536, 1) end
  end

  # ------------------------------------------------------------------ handled

  test "a MOVE in order: recv_next, the player's direction at once, the native session's ack number, last_rx" do
    a = peer(4)
    open(30_020, a, 77, rn: 4)
    assert {4, :never, false, @shard} = ViewNif.rx_peek(30_020)
    assert {@move, []} = one(a, move(77, 4, 9, 3.0, 4.0), 5000)
    assert {5, 5000, false, @shard} = ViewNif.rx_peek(30_020)
    # the unit direction and move_seq are the player's now; nothing moved yet (p1_run does)
    {100.0, 100.0, dx, dy, 0, 9, _, _, _} = ViewNif.p1_peek(30_020, 0)
    assert_in_delta dx, 0.6, 1.0e-6
    assert_in_delta dy, 0.8, 1.0e-6
    assert {5, 1, 0, [], false} = ViewNif.sess_info(30_020)

    # three in one drain, with an unreliable tail on one: in order, the last one stays
    {codes, declined} =
      feed(
        [
          {a, move(77, 5, 10, 1.0, 0.0)},
          {a, move(77, 6, 11, 0.0, 1.0, <<1, 2, 3, 4, 5>>)},
          {a, move(77, 7, 12, -1.0, 0.0)}
        ],
        5050
      )

    assert codes == [@move, @move, @move] and declined == []
    assert {8, 5050, false, @shard} = ViewNif.rx_peek(30_020)
    assert {_, _, -1.0, +0.0, 0, 12, _, _, _} = ViewNif.p1_peek(30_020, 0)
    assert {8, 1, 0, [], false} = ViewNif.sess_info(30_020)
  end

  test "a datagram without reliable messages: handled, only last_rx and the ack move" do
    a = peer(5)
    open(30_030, a, 78, rn: 3)
    assert {@ack, []} = one(a, data(78, 1, []), 700)
    assert {3, 700, false, @shard} = ViewNif.rx_peek(30_030)

    # trailing bytes after the header are the unreliable part: ignored, as Wire.parse_datagram does
    assert {@ack, []} = one(a, data(78, 1, [], <<9, 9, 9>>), 800)
    assert {3, 800, false, @shard} = ViewNif.rx_peek(30_030)
    assert {3, 1, 0, [], false} = ViewNif.sess_info(30_030)
    assert {_, _, +0.0, +0.0, 0, 0, _, _, _} = ViewNif.p1_peek(30_030, 0)
  end

  test "a handled MOVE leaves the player as p1_run leaves it for the same MOVE (odd directions too)" do
    a = peer(6)
    open(30_040, a, 80)
    # the twin gets its MOVEs the old way: entries handed to p1_run
    :ok = ViewNif.p1_open(30_041, @shard + 1, 30_042, 100.0, 100.0, 0)

    f32 = fn v ->
      <<w::float-32-little>> = <<v::float-32-little>>
      w
    end

    dirs = [
      {1.0, 0.0},
      {0.0, 0.0},
      {-0.0, 0.0},
      {f32.(1.0e-7), f32.(-1.0e-7)},
      {f32.(1.0e-40), 0.0},
      {3.0e38, 3.0e38},
      {f32.(1.0e30), f32.(-2.0e30)},
      {f32.(0.3), f32.(-0.7)},
      {-3.0e38, 1.0},
      {f32.(1.0e-20), f32.(1.0e-20)}
    ]

    for {{dx, dy}, i} <- Enum.with_index(dirs, 1) do
      assert {@move, []} = one(a, move(80, i, 100 + i, dx, dy))
      ViewNif.p1_run(@shard, i, <<>>)

      ViewNif.p1_run(
        @shard + 1,
        i,
        <<30_041::16-little, 100 + i::32-little, dx::float-32-little, dy::float-32-little>>
      )

      {x1, y1, dx1, dy1, l1, m1, _, _, _} = ViewNif.p1_peek(30_040, i)
      {x2, y2, dx2, dy2, l2, m2, _, _, _} = ViewNif.p1_peek(30_041, i)
      # bit for bit (0.0 and -0.0 differ under ===)
      assert {x1, y1, dx1, dy1, l1, m1} === {x2, y2, dx2, dy2, l2, m2}
    end
  end

  test "a session whose lock is taken: the datagram is still handled, its ack and ack number wait for the next one" do
    a = peer(7)
    open(30_050, a, 81)
    assert :ok = ViewNif.sess_hold(30_050, true)
    assert {@move, []} = one(a, move(81, 1, 4, 1.0, 0.0), 900)
    assert {2, 900, false, @shard} = ViewNif.rx_peek(30_050)
    assert {_, _, 1.0, +0.0, 0, 4, _, _, _} = ViewNif.p1_peek(30_050, 0)
    assert :ok = ViewNif.sess_hold(30_050, false)
    # the native session still says 1; the next datagram (any) brings it up to date
    assert {1, 1, 0, [], false} = ViewNif.sess_info(30_050)
    assert {@ack, []} = one(a, data(81, 1, []), 950)
    assert {2, 1, 0, [], false} = ViewNif.sess_info(30_050)
  end

  # ------------------------------------------------------------------ declined

  test "what is not a DATA datagram, or too short to be one, is declined untouched" do
    a = peer(8)
    open(30_060, a, 90)
    hello = <<1, 5::64-little, 0::size(23 * 8)>>
    connect = <<3, 5::64-little, 6::64-little>>
    bye = <<6, 90::32-little>>
    short = binary_part(data(90, 1, []), 0, 20)

    for d <- [hello, connect, bye, short, <<>>, <<5>>, <<9, 9, 9>>] do
      assert {@kind, [{^a, 0, ^d}]} = one(a, d)
    end

    assert {1, :never, false, @shard} = ViewNif.rx_peek(30_060)
  end

  test "an unknown address and a wrong session id are declined, and the session keeps its lane" do
    a = peer(9)
    stranger = peer(10)
    open(30_070, a, 91)
    m = move(91, 1, 1, 1.0, 0.0)
    assert {@addr, [{^stranger, 0, ^m}]} = one(stranger, m)
    # the same address, another port
    {ip, port} = a
    assert {@addr, _} = one({ip, port + 1}, m)
    wrong = move(92, 1, 1, 1.0, 0.0)
    assert {@sid, [{^a, 0, ^wrong}]} = one(a, wrong)
    assert {1, :never, false, @shard} = ViewNif.rx_peek(30_070)
    assert {_, _, +0.0, +0.0, 0, 0, _, _, _} = ViewNif.p1_peek(30_070, 0)
    assert {@move, []} = one(a, m)
  end

  test "every reason that gives the lane back: the datagram carries C's recv_next, the later ones 0" do
    cases = [
      {@nrel,
       fn sid ->
         data(sid, 1, [{3, Wire.move_frame(1, 1.0, 0.0)}, {4, Wire.move_frame(2, 0.0, 1.0)}])
       end},
      {@shape, fn sid -> data(sid, 1, [{3, Wire.use_frame(8)}]) end},
      {@shape, fn sid -> data(sid, 1, [{3, Wire.layer_frame(8, 1)}]) end},
      {@shape, fn sid -> data(sid, 1, [{3, Wire.plant_frame(4, 4, 1)}]) end},
      {@shape, fn sid -> data(sid, 1, [{3, Wire.hello_frame("abcdefghij")}]) end},
      # a MOVE and a USE in one reliable message
      {@shape,
       fn sid -> data(sid, 1, [{3, Wire.move_frame(1, 1.0, 0.0) <> Wire.use_frame(2)}]) end},
      # a 15-byte message whose frame says another length, or another opcode
      {@shape, fn sid -> data(sid, 1, [{3, <<12::16-little, 0x02, 0::size(12 * 8)>>}]) end},
      {@shape, fn sid -> data(sid, 1, [{3, <<13::16-little, 0x03, 0::size(12 * 8)>>}]) end},
      # cut short: the reliable entry says 15 bytes and 14 came
      {@shape, fn sid -> binary_part(move(sid, 3, 1, 1.0, 0.0), 0, 41) end},
      # a duplicate, a gap
      {@seq, fn sid -> move(sid, 2, 1, 1.0, 0.0) end},
      {@seq, fn sid -> move(sid, 4, 1, 1.0, 0.0) end},
      # NaN, +inf, -inf, in either direction
      {@nan, fn sid -> move_bits(sid, 3, 1, 0x7FC00000, 0) end},
      {@nan, fn sid -> move_bits(sid, 3, 1, 0, 0x7F800000) end},
      {@nan, fn sid -> move_bits(sid, 3, 1, 0xFF800000, 0x3F800000) end},
      {@nan, fn sid -> move_bits(sid, 3, 1, 0x3F800000, 0xFFC00001) end}
    ]

    for {{code, make}, i} <- Enum.with_index(cases) do
      slot = 30_100 + i
      a = peer(100 + i)
      sid = 500 + i
      open(slot, a, sid, rn: 3)
      d = make.(sid)
      good = move(sid, 3, 77, 1.0, 0.0)
      ackd = data(sid, 1, [])
      {codes, declined} = feed([{a, d}, {a, good}, {a, ackd}], 4000)
      assert codes == [code, @slow, @slow], "case #{i}"

      # the first one hands the lane over with recv_next 3; the rest of the session's datagrams follow it, in order
      assert declined == [{a, 3, d}, {a, 0, good}, {a, 0, ackd}], "case #{i}"
      # nothing of the session moved in C
      assert {3, :never, true, @shard} = ViewNif.rx_peek(slot)
      assert {_, _, +0.0, +0.0, 0, 0, _, _, _} = ViewNif.p1_peek(slot, 0)
      assert {3, 1, 0, [], false} = ViewNif.sess_info(slot)

      # Elixir handled them and gives the lane back at its recv_next: C continues from there
      :ok = ViewNif.rx_resume(<<slot::16-little, 9::32-little>>)
      assert {9, :never, false, @shard} = ViewNif.rx_peek(slot)
      assert {[@seq], [{^a, 9, _}]} = feed([{a, good}], 4100)
      :ok = ViewNif.rx_resume(<<slot::16-little, 9::32-little>>)
      assert {@move, []} = one(a, move(sid, 9, 78, 1.0, 0.0), 4200)
      assert {10, 4200, false, @shard} = ViewNif.rx_peek(slot)
    end
  end

  test "a session that just registered is Elixir's until the first resume; a resume is taken once" do
    a = peer(11)
    open(30_200, a, 95, lane: :elixir, rn: 2)
    m = move(95, 2, 1, 1.0, 0.0)
    ackd = data(95, 1, [])
    # slow from the start: declined without a recv_next (Elixir's own is the truth)
    assert {[@slow, @slow], [{^a, 0, ^m}, {^a, 0, ^ackd}]} = feed([{a, m}, {a, ackd}])
    # recv_next 0 is not a number of the lane: ignored
    :ok = ViewNif.rx_resume(<<30_200::16-little, 0::32-little>>)
    assert {_, :never, true, @shard} = ViewNif.rx_peek(30_200)
    :ok = ViewNif.rx_resume(<<30_200::16-little, 3::32-little>>)
    assert {3, :never, false, @shard} = ViewNif.rx_peek(30_200)
    assert {@move, []} = one(a, move(95, 3, 2, 1.0, 0.0))
    # C holds the lane: a late or repeated resume must not take its recv_next back
    :ok = ViewNif.rx_resume(<<30_200::16-little, 3::32-little>>)
    assert {4, 1000, false, @shard} = ViewNif.rx_peek(30_200)
    # an unregistered slot ignores it; a bad size is refused
    :ok = ViewNif.rx_resume(<<30_201::16-little, 3::32-little>>)
    assert ViewNif.rx_peek(30_201) == :off
    assert_raise ArgumentError, fn -> ViewNif.rx_resume(<<1, 2, 3>>) end
  end

  test "the last reliable number of the u32 range is left to Elixir" do
    a = peer(12)
    open(30_210, a, 96, rn: 0xFFFFFFFE)
    assert {@move, []} = one(a, move(96, 0xFFFFFFFE, 1, 1.0, 0.0))
    assert {@seq, [{^a, 0xFFFFFFFF, _}]} = one(a, move(96, 0xFFFFFFFF, 2, 1.0, 0.0))
  end

  # ------------------------------------------------------------------ idle

  test "rx_idle: the shard's players C handled nothing of since the cutoff" do
    [a, b, c, d] = for i <- 20..23, do: peer(i)
    open(30_300, a, 1)
    open(30_301, b, 2)
    open(30_302, c, 3)
    # a player of the shard that is not registered, and one of another shard
    :ok = ViewNif.sess_open(30_303, 9, SendNif.sockaddr(d), 4, 1)
    :ok = ViewNif.p1_open(30_303, @shard, 9, 1.0, 1.0, 0)
    open(30_304, d, 5, shard: @shard + 1)

    idle = fn cutoff ->
      for(<<s::16-little <- ViewNif.rx_idle(@shard, cutoff)>>, do: s) |> Enum.sort()
    end

    # nothing handled yet: all of them, whatever the cutoff
    assert idle.(-1_000_000) == [30_300, 30_301, 30_302, 30_303]
    assert {@move, []} = one(a, move(1, 1, 1, 1.0, 0.0), 10_000)
    assert {@ack, []} = one(b, data(2, 1, []), 12_000)
    # a declined datagram is not C's: Elixir's own last_rx has it
    assert {@shape, _} = one(c, data(3, 1, [{1, Wire.use_frame(1)}]), 12_000)
    assert idle.(10_000) == [30_302, 30_303]
    assert idle.(10_001) == [30_300, 30_302, 30_303]
    assert idle.(12_001) == [30_300, 30_301, 30_302, 30_303]
    # the clock of the monotonic time may be negative
    assert {@ack, []} = one(a, data(1, 1, []), -500)
    assert idle.(-500) == [30_302, 30_303]
    assert idle.(-499) == [30_300, 30_302, 30_303]
  end

  # ------------------------------------------------------------------ the drain on a socket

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
    {rx, SendNif.fd(rx), port, tx, {{127, 0, 0, 1}, txport}}
  end

  # the bytes the kernel holds for the socket's queued datagrams (SO_MEMINFO's rmem_alloc)
  defp queued(sock) do
    {:ok, [{_, <<rmem::32-native, _::binary>>}]} = :inet.getopts(sock, [{:raw, 1, 55, 36}])
    rmem
  end

  # send, and wait until the receiver's queue holds each datagram (its queue grows with every one)
  defp send_all(tx, rx, port, list) do
    for d <- list do
      before = queued(rx)
      :ok = :gen_udp.send(tx, {127, 0, 0, 1}, port, d)
      wait_until(fn -> queued(rx) > before end)
    end
  end

  defp wait_until(fun, n \\ 2000) do
    cond do
      fun.() -> :ok
      n == 0 -> flunk("a datagram never reached the socket")
      true -> Process.sleep(1) && wait_until(fun, n - 1)
    end
  end

  test "rx_drain: an empty queue, handled and declined datagrams in order, Max, bad arguments" do
    {rx, fd, port, tx, a} = pair()
    {:ok, tx2} = :gen_udp.open(0, [:binary, active: false, ip: {127, 0, 0, 1}])
    {:ok, port2} = :inet.port(tx2)
    stranger = {{127, 0, 0, 1}, port2}
    assert ViewNif.rx_drain(fd, 100, @shard, 1, 0) == {0, <<>>, 0, 0, 0}

    open(30_400, a, 60)
    use_d = data(60, 1, [{2, Wire.use_frame(3)}])
    late = move(60, 2, 9, 0.0, 1.0)
    strange = move(60, 1, 9, 0.0, 1.0)
    send_all(tx, rx, port, [move(60, 1, 5, 1.0, 0.0), data(60, 1, []), use_d, <<>>, late])
    send_all(tx2, rx, port, [strange])
    assert {6, blob, 0, 2, ns} = ViewNif.rx_drain(fd, 100, @shard, 2222, 1)
    assert ns > 0
    assert unpack(blob) == [{a, 2, use_d}, {a, 0, <<>>}, {a, 0, late}, {stranger, 0, strange}]
    assert {2, 2222, true, @shard} = ViewNif.rx_peek(30_400)
    assert {_, _, 1.0, +0.0, 0, 5, _, _, _} = ViewNif.p1_peek(30_400, 0)
    assert ViewNif.rx_drain(fd, 100, @shard, 1, 0) == {0, <<>>, 0, 0, 0}

    # more than one recvmmsg batch (64), cut by Max, nothing lost or reordered
    :ok = ViewNif.rx_resume(<<30_400::16-little, 2::32-little>>)
    send_all(tx, rx, port, for(i <- 2..301, do: move(60, i, i, 1.0, 0.0)))
    send_all(tx2, rx, port, [strange, strange])
    assert {70, <<>>, 0, 70, 0} = ViewNif.rx_drain(fd, 70, @shard, 3000, 0)
    assert {72, 3000, false, @shard} = ViewNif.rx_peek(30_400)
    assert {232, blob, 0, 230, 0} = ViewNif.rx_drain(fd, 8192, @shard, 3001, 0)
    assert unpack(blob) == [{stranger, 0, strange}, {stranger, 0, strange}]
    assert {302, 3001, false, @shard} = ViewNif.rx_peek(30_400)
    assert {_, _, 1.0, +0.0, 0, 301, _, _, _} = ViewNif.p1_peek(30_400, 0)

    # a 1,400-byte datagram comes back whole; one past the slot size is cut to it (2,048), as SendNif.rx_drain does
    big = :crypto.strong_rand_bytes(1400)
    huge = :crypto.strong_rand_bytes(3000)
    send_all(tx2, rx, port, [big, huge])
    assert {2, blob, 0, 0, 0} = ViewNif.rx_drain(fd, 100, @shard, 1, 0)
    assert [{^stranger, 0, ^big}, {^stranger, 0, cut}] = unpack(blob)
    assert cut == binary_part(huge, 0, 2048)

    assert_raise ArgumentError, fn -> ViewNif.rx_drain(fd, 0, @shard, 1, 0) end
    assert_raise ArgumentError, fn -> ViewNif.rx_drain(fd, 10, 64, 1, 0) end
    assert_raise ArgumentError, fn -> ViewNif.rx_drain(:x, 10, @shard, 1, 0) end
    assert {0, <<>>, errno, 0, 0} = ViewNif.rx_drain(9999, 5, @shard, 1, 0)
    assert errno != 0
    # rx_feed checks its blob's framing
    assert_raise ArgumentError, fn -> ViewNif.rx_feed(@shard, 1, <<1, 2, 3>>) end

    assert_raise ArgumentError, fn ->
      ViewNif.rx_feed(@shard, 1, <<1, 2, 3, 4, 0, 9, 5, 0, 1>>)
    end

    assert ViewNif.rx_feed(@shard, 1, <<>>) == {<<>>, <<>>}
  end

  test "rx_reset forgets one shard's table and slots, not another shard's" do
    a = peer(20)
    b = peer(21)
    open(30_450, a, 51)
    open(30_451, b, 52, shard: @shard + 1)
    m = fn sid, seq -> move(sid, seq, seq, 1.0, 0.0) end
    assert {[@move], []} = feed([{a, m.(51, 1)}])
    assert {[@move], []} = feed([{b, m.(52, 1)}], 1000, @shard + 1)
    assert :ok = ViewNif.rx_reset(@shard)
    assert ViewNif.rx_peek(30_450) == :off
    assert {_, 0} = ViewNif.rx_tab(@shard)
    d = m.(51, 2)
    assert {[@addr], [{^a, 0, ^d}]} = feed([{a, d}])
    # the other shard keeps its registration, its lane and its address
    assert {2, _, false, _} = ViewNif.rx_peek(30_451)
    assert {[@move], []} = feed([{b, m.(52, 2)}], 1000, @shard + 1)
    # the slot can register again afterwards (the player is still there)
    assert ViewNif.rx_open(30_450, @shard)
    assert ViewNif.rx_find(@shard, SendNif.sockaddr(a)) == {30_450, 51}
    assert_raise ArgumentError, fn -> ViewNif.rx_reset(64) end
  end

  test "one drain of many large declined datagrams does not keep its buffer on the thread" do
    {rx, fd, port, tx, _a} = pair()
    # the buffer is the scheduler thread's: stay on one
    :erlang.process_flag(:scheduler, 1)
    big = :crypto.strong_rand_bytes(2048)
    # 640 x ~2 KB declined (unknown address is not even needed: nothing is registered): 1.3 MB of blob
    send_all(tx, rx, port, List.duplicate(big, 640))
    assert {640, blob, 0, 0, 0} = ViewNif.rx_drain(fd, 8192, @shard, 1, 0)
    assert byte_size(blob) == 640 * (12 + 2048)
    assert ViewNif.rx_outcap() == 0
    # a small drain keeps its buffer for the next one
    send_all(tx, rx, port, [big])
    assert {1, _, 0, 0, 0} = ViewNif.rx_drain(fd, 8192, @shard, 1, 0)
    assert ViewNif.rx_outcap() in [0, 64 * 1024]
    :erlang.process_flag(:scheduler, 0)
  end
end
