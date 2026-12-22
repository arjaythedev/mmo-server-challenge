defmodule NetherFarm.WireTest do
  use ExUnit.Case, async: true

  alias NetherFarm.Wire

  test "server frames have the documented layout" do
    assert Wire.welcome(7, 100, 1.5, 2.5, "ann") ==
             <<18 + 3::16-little, 0x81, 7::32-little, 100::32-little, 1.5::float-32-little, 2.5::float-32-little, 3, "ann">>

    assert Wire.info(9, "bob") == <<1 + 4 + 1 + 3::16-little, 0x84, 9::32-little, 3, "bob">>
    assert Wire.result(5, 2, 123_456_789_012) == <<15::16-little, 0x85, 5::32-little, 2::16-little, 123_456_789_012::64-little>>
    assert Wire.reject(3, 15) == <<3::16-little, 0x88, 3, 15>>
    assert byte_size(Wire.hotspot(1, 2.0, 3.0, 200.0)) == 19
    assert Wire.leave(4, [1, 2, 3]) == <<19::16-little, 0x83, 4::32-little, 3::16-little, 1::32-little, 2::32-little, 3::32-little>>
    assert byte_size(Wire.tick_end(1, 2, 3.0, 4.0, 0, 0)) == 21
    assert byte_size(Wire.state_record(1, 2.0, 3.0, 0)) == 13
    assert Wire.state(8, [Wire.state_record(1, 2.0, 3.0, 0)]) |> byte_size() == 9 + 13
  end

  test "client frames round trip" do
    body = Wire.hello_frame("ann") <> Wire.move_frame(7, 0.5, -1.0) <> Wire.use_frame(9) <> Wire.layer_frame(3, 2)
    assert Wire.parse_frames(body) == {:ok, [{:hello, "ann"}, {:move, 7, 0.5, -1.0}, {:use, 9}, {:layer, 3, 2}]}
  end

  test "extension opcodes are accepted and ignored" do
    assert Wire.parse_frames(<<4::16-little, 0xA1, 1, 2, 3>>) == {:ok, [:ext]}
  end

  test "chat: 1 to 120 bytes parse, anything else is an ignored extension message" do
    assert Wire.parse_frames(Wire.chat_frame("Good evening.")) == {:ok, [{:chat, "Good evening."}]}
    text = String.duplicate("a", 120)
    assert Wire.parse_frames(Wire.chat_frame(text)) == {:ok, [{:chat, text}]}
    # empty, 121 bytes, a length byte that disagrees with the frame
    assert Wire.parse_frames(<<2::16-little, 0xA8, 0>>) == {:ok, [:ext]}
    assert Wire.parse_frames(Wire.chat_frame(text <> "a")) == {:ok, [:ext]}
    assert Wire.parse_frames(<<5::16-little, 0xA8, 9, "ab", 0>>) == {:ok, [:ext]}
    assert Wire.chat(7, "hi") == <<1 + 4 + 1 + 2::16-little, 0xA7, 7::32-little, 2, "hi">>
  end

  test "malformed core frames are errors" do
    # unknown core opcode, zero length, short payload, trailing bytes, a partial frame, NaN, bad UTF-8
    assert Wire.parse_frames(<<1::16-little, 0x55>>) == :error
    assert Wire.parse_frames(<<0::16-little>>) == :error
    assert Wire.parse_frames(<<5::16-little, 0x03, 1, 2, 3>>) == :error
    assert Wire.parse_frames(<<7::16-little, 0x03, 1, 0, 0, 0, 9, 9>>) == :error
    assert Wire.parse_frames(<<5::16-little, 0x03, 1, 0>>) == :error
    assert Wire.parse_frames(<<13::16-little, 0x02, 1::32-little, 0x7FC00000::32-little, 0::32>>) == :error
    assert Wire.parse_frames(<<13::16-little, 0x02, 1::32-little, 0x7F800000::32-little, 0::32>>) == :error
    assert Wire.parse_frames(<<4::16-little, 0x01, 2, 0xFF, 0xFE>>) == :error
    assert Wire.parse_frames(<<2::16-little, 0x01, 5>>) == :error
    # a valid frame followed by garbage
    assert Wire.parse_frames(Wire.use_frame(1) <> <<9>>) == :error
  end

  test "datagrams parse" do
    assert Wire.parse_datagram(<<1, 42::64-little, 0::size(23 * 8)>>) == {:hello, 42}
    # a HELLO shorter than 32 bytes is ignored
    assert Wire.parse_datagram(<<1, 42::64-little, 0::size(10 * 8)>>) == :ignore
    assert Wire.parse_datagram(<<3, 42::64-little, 99::64-little>>) == {:connect, 42, 99}
    assert Wire.parse_datagram(<<6, 77::32-little>>) == {:bye, 77}
    assert Wire.parse_datagram(<<9, 1, 2>>) == :ignore

    body = Wire.hello_frame("a")
    data = <<5, 7::32-little, 3::32-little, 0::32, 2::32-little, 0, 1, 1::16-little, 1::32-little, byte_size(body)::16-little, body::binary>>
    assert Wire.parse_datagram(data) == {:data, 7, 3, [{1, body}]}
    # a reliable entry longer than the datagram
    assert Wire.parse_datagram(binary_part(data, 0, byte_size(data) - 1)) == :ignore
  end

  test "parse_hot answers like parse_datagram, except a lone MOVE datagram, which it answers in one tuple" do
    mv = Wire.move_frame(7, 0.5, -0.25)
    data = <<5, 9::32-little, 3::32-little, 0::32, 2::32-little, 0, 1, 1::16-little, 4::32-little, byte_size(mv)::16-little, mv::binary>>
    assert Wire.parse_datagram(data) == {:data, 9, 3, [{4, mv}]}
    assert Wire.parse_hot(data) == {:move_data, 9, 3, 4, 7, 0.5, -0.25}
    # an unreliable tail is ignored by both
    assert Wire.parse_hot(data <> <<0, 0, 0>>) == {:move_data, 9, 3, 4, 7, 0.5, -0.25}

    # not that shape: the general answer
    hello = Wire.hello_frame("a")
    d2 = <<5, 9::32-little, 3::32-little, 0::32, 2::32-little, 0, 1, 1::16-little, 1::32-little, byte_size(hello)::16-little, hello::binary>>
    two = <<5, 9::32-little, 3::32-little, 0::32, 2::32-little, 0, 1, 2::16-little, 4::32-little, byte_size(mv)::16-little, mv::binary, 5::32-little,
            byte_size(mv)::16-little, mv::binary>>
    nan = <<0, 0, 0xC0, 0x7F>>
    bad = <<5, 9::32-little, 3::32-little, 0::32, 2::32-little, 0, 1, 1::16-little, 4::32-little, 15::16-little, 13::16-little, 2, 7::32-little, nan::binary, nan::binary>>

    for d <- [d2, two, bad, binary_part(data, 0, byte_size(data) - 1), <<1, 42::64-little, 0::size(23 * 8)>>, <<6, 77::32-little>>, <<9, 1>>, <<>>] do
      assert Wire.parse_hot(d) == Wire.parse_datagram(d)
    end
  end

  defp records(n), do: for(i <- 1..n//1, do: Wire.state_record(i, i * 1.0, 2.0, 0))

  # what a client sees in a tick's datagrams, in order: {rel seqs, frames of unreliable lane}
  defp unpack(dgrams) do
    dgrams = Enum.map(dgrams, &IO.iodata_to_binary/1)
    for d <- dgrams, do: assert(byte_size(d) <= 1400)
    nsegs = for <<5, _::binary-size(16), _seg, nseg, _::binary>> <- dgrams, do: nseg
    assert nsegs == List.duplicate(length(dgrams), length(dgrams))
    segs = for <<5, _::binary-size(16), seg, _::binary>> <- dgrams, do: seg
    assert segs == Enum.to_list(0..(length(dgrams) - 1))

    Enum.map(dgrams, fn <<5, _::binary-size(12), _rel_next::32-little, _seg, _nseg, nrel::16-little, rest::binary>> ->
      {rels, unrel} = take_rels(rest, nrel, [])
      {rels, frames(unrel, [])}
    end)
  end

  defp take_rels(rest, 0, acc), do: {Enum.reverse(acc), rest}
  defp take_rels(<<seq::32-little, len::16-little, body::binary-size(len), rest::binary>>, n, acc), do: take_rels(rest, n - 1, [{seq, body} | acc])

  defp frames(<<>>, acc), do: Enum.reverse(acc)
  defp frames(<<len::16-little, op, payload::binary-size(len - 1), rest::binary>>, acc), do: frames(rest, [{op, payload} | acc])

  test "a small tick is one datagram: reliable messages, STATE, then TICK_END" do
    te = Wire.tick_end(9, 4, 1.0, 2.0, 0, 0)
    [dgram] = Wire.pack_tick(55, 3, 9, 8, [{7, "abc"}, {8, "de"}], records(3), te)
    assert [{[{7, "abc"}, {8, "de"}], [{0x82, state}, {0x87, _}]}] = unpack([dgram])
    assert <<9::32-little, 3::16-little, _::binary-size(39)>> = state
    bin = IO.iodata_to_binary(dgram)
    assert <<5, 55::32-little, 3::32-little, 9::32-little, 8::32-little, 0, 1, 2::16-little, _::binary>> = bin
  end

  test "a big tick is split into datagrams of at most 1,400 bytes, with TICK_END last" do
    te = Wire.tick_end(9, 4, 1.0, 2.0, 0, 0)
    rels = for seq <- 1..5, do: {seq, :binary.copy(<<seq>>, 1000)}
    dgrams = Wire.pack_tick(55, 1, 9, 6, rels, records(300), te)
    parts = unpack(dgrams)
    assert length(parts) > 4

    # every reliable message once, in order, and every record once
    assert parts |> Enum.flat_map(&elem(&1, 0)) |> Enum.map(&elem(&1, 0)) == [1, 2, 3, 4, 5]

    ids =
      for {_, frames} <- parts,
          {0x82, <<_tick::32-little, n::16-little, recs::binary>>} <- frames,
          i <- 0..(n - 1)//1 do
        <<id::32-little, _::binary>> = binary_part(recs, i * 13, 13)
        id
      end

    assert Enum.sort(ids) == Enum.to_list(1..300)
    all = Enum.flat_map(parts, &elem(&1, 1))
    assert {0x87, _} = List.last(all)
    assert Enum.count(all, &(elem(&1, 0) == 0x87)) == 1
  end

  test "TICK_END that does not fit goes into one more datagram" do
    te = Wire.tick_end(1, 1, 1.0, 1.0, 0, 0)
    # 107 records fill a datagram exactly: 21 + 9 + 13 * 107 = 1421 > 1400, so use 105: 21 + 9 + 1365 = 1395
    parts = unpack(Wire.pack_tick(1, 1, 1, 1, [], records(105), te))
    assert length(parts) == 2
    assert [{[], [{0x82, _}]}, {[], [{0x87, _}]}] = parts
  end

  test "split_frames cuts reliable bodies at frame boundaries, at most 1,300 bytes" do
    frames = for i <- 1..40, do: Wire.info(i, String.duplicate("n", 15 + rem(i, 3)))
    bodies = Wire.split_frames(frames)
    assert Enum.all?(bodies, &(byte_size(&1) <= 1300))
    assert Enum.join(bodies) == Enum.join(frames)
    for b <- bodies, do: assert({:ok, _} = frames_ok(b))
    assert Wire.split_frames([]) == []
  end

  defp frames_ok(b), do: {:ok, frames(b, [])}

  test "pack_tick_spans cuts big slices at record boundaries" do
    spans = [{300, :binary.copy(<<1>>, 300 * 13)}, {5, :binary.copy(<<2>>, 5 * 13)}]
    te = Wire.tick_end(9, 1, 1.0, 2.0, 0, 0)
    dgrams = Wire.pack_tick_spans(1, 1, 9, 1, [], spans, te) |> Enum.map(&IO.iodata_to_binary/1)
    assert Enum.all?(dgrams, &(byte_size(&1) <= 1400))

    counts =
      for <<5, _::binary-size(16), _seg, _nseg, 0::16-little, frames::binary>> <- dgrams,
          do: state_count(frames, 0)

    assert Enum.sum(counts) == 305
  end

  defp state_count(<<>>, n), do: n
  defp state_count(<<len::16-little, 0x82, _tick::32-little, k::16-little, rest::binary>>, n) do
    <<_::binary-size(^len - 7), rest::binary>> = rest
    state_count(rest, n + k)
  end

  defp state_count(<<len::16-little, _op, rest::binary>>, n) do
    <<_::binary-size(^len - 1), rest::binary>> = rest
    state_count(rest, n)
  end
end
