defmodule NetherFarm.Wire do
  @moduledoc """
  The wire format (docs/PROTOCOL.md): game frames (`u16 len, u8 op, payload`) and the UDP
  datagrams that carry them. Everything here is pure: bytes in, terms out, and the reverse.
  """

  @dgram_max 1400
  @rel_max 1300
  @data_hdr 21
  @rel_hdr 6
  @hello_min 32

  def dgram_max, do: @dgram_max
  def rel_max, do: @rel_max

  # ------------------------------------------------------------------ frames, server -> client

  def welcome(id, tick, x, y, name) do
    n = byte_size(name)
    <<1 + 4 + 4 + 4 + 4 + 1 + n::16-little, 0x81, id::32-little, tick::32-little, x::float-32-little, y::float-32-little, n, name::binary>>
  end

  def info(id, name) do
    n = byte_size(name)
    <<1 + 4 + 1 + n::16-little, 0x84, id::32-little, n, name::binary>>
  end

  def result(seq, outcome, balance) do
    <<15::16-little, 0x85, seq::32-little, outcome::16-little, balance::64-little>>
  end

  def hotspot(tick, x, y, radius) do
    <<17::16-little, 0x86, tick::32-little, x::float-32-little, y::float-32-little, radius::float-32-little>>
  end

  # ---- the farming layer, server -> client (DESIGN.md, "Extension messages")

  def farm_info(version, offered), do: <<10::16-little, 0xA0, version, offered::64-little>>

  @doc """
  INV: `items` is `[{item, count}]` in item order. `offered` ends the frame so that everyone who farms
  sees the castle rise, not only those who sell.
  """
  def inv(coins, plot_cap, plot_used, rank, points, points_next, scythe, can, grace, items, offered) do
    n = length(items)
    body = for {item, count} <- items, do: <<item, count::32-little>>

    [
      <<1 + 8 + 2 + 2 + 1 + 4 + 4 + 3 + 1 + 5 * n + 8::16-little, 0xA1, coins::64-little, plot_cap::16-little, plot_used::16-little, rank,
        points::32-little, points_next::32-little, scythe, can, grace, n>>,
      body,
      <<offered::64-little>>
    ]
    |> IO.iodata_to_binary()
  end

  @doc "CHUNK: `tiles` is `[{idx, crop, stage, flags, owner, next}]`."
  def chunk(cx, cy, tiles) do
    n = length(tiles)
    body = for {idx, crop, stage, flags, owner, next} <- tiles, do: <<idx, crop, stage, flags, owner::32-little, next::32-little>>
    [<<1 + 8 + 2 + 12 * n::16-little, 0xA2, cx::32-signed-little, cy::32-signed-little, n::16-little>> | body] |> IO.iodata_to_binary()
  end

  def chunk_drop(cx, cy), do: <<9::16-little, 0xA3, cx::32-signed-little, cy::32-signed-little>>

  @doc "TILES: `entries` are 19-byte binaries made by `tile_entry/7`."
  def tiles(tick, entries) do
    n = length(entries)
    [<<1 + 4 + 2 + 19 * n::16-little, 0xA4, tick::32-little, n::16-little>> | entries] |> IO.iodata_to_binary()
  end

  def tile_entry(tx, ty, crop, stage, flags, owner, next),
    do: <<tx::32-signed-little, ty::32-signed-little, crop, stage, flags, owner::32-little, next::32-little>>

  @doc "LOOT: `items` is `[{item, count}]`, then the rank points and the grace the swing or harvest gave."
  def loot(use_seq, items, points, grace) do
    n = length(items)
    body = for {item, count} <- items, do: <<item, count::16-little>>
    [<<1 + 4 + 1 + 3 * n + 3::16-little, 0xA5, use_seq::32-little, n>>, body, <<points::16-little, grace>>] |> IO.iodata_to_binary()
  end

  @doc "CHAT: what `from` said (already cleaned, at most 120 bytes), to those who hear it."
  def chat(from, text) do
    n = byte_size(text)
    <<1 + 4 + 1 + n::16-little, 0xA7, from::32-little, n, text::binary>>
  end

  @doc "ANNOUNCE: `id` (named `name`, at most 16 bytes) found `item` at `x, y`; to every player but the finder."
  def announce(id, item, x, y, name) do
    n = byte_size(name)
    <<1 + 4 + 1 + 8 + 1 + n::16-little, 0xA9, id::32-little, item, x::float-32-little, y::float-32-little, n, name::binary>>
  end

  def sold(shop, coins, points, offered), do: <<18::16-little, 0xA6, shop, coins::32-little, points::32-little, offered::64-little>>

  def reject(op, reason), do: <<3::16-little, 0x88, op, reason>>

  @doc "One LEAVE frame for up to a few hundred ids (it must fit a reliable message)."
  def leave(tick, ids) do
    n = length(ids)
    [<<1 + 4 + 2 + 4 * n::16-little, 0x83, tick::32-little, n::16-little>> | for(id <- ids, do: <<id::32-little>>)]
    |> IO.iodata_to_binary()
  end

  def tick_end(tick, move_seq, x, y, flags, layer) do
    <<19::16-little, 0x87, tick::32-little, move_seq::32-little, x::float-32-little, y::float-32-little, flags, layer>>
  end

  @doc "A STATE record: `u32 id, f32 x, f32 y, u8 flags` (13 bytes)."
  def state_record(id, x, y, flags), do: <<id::32-little, x::float-32-little, y::float-32-little, flags>>

  @doc "A whole STATE frame holding `records` (already 13-byte binaries)."
  def state(tick, records) do
    n = length(records)
    [<<1 + 4 + 2 + 13 * n::16-little, 0x82, tick::32-little, n::16-little>> | records] |> IO.iodata_to_binary()
  end

  # ------------------------------------------------------------------ frames, client -> server

  @doc """
  Parse the whole frames of one reliable message into messages:
  `{:hello, name}`, `{:move, seq, dx, dy}`, `{:use, seq}`, `{:layer, seq, layer}`, the farming messages
  (`{:plant, tx, ty, crop}`, `{:water, tx, ty, with_grace}`, `{:harvest, tx, ty}`, `{:sell, shop}`,
  `{:buy, kind, item, count}`), the nearby chat (`{:chat, text}`, 1 to 120 bytes), or `:ext` (any other extension opcode, 0xA0 and up, or a malformed farming message). `:error` for anything malformed (unknown opcode below
  0xA0, short payload, trailing bytes, zero length, a partial frame, a non-finite float).
  """
  def parse_frames(body), do: parse_frames(body, [])

  defp parse_frames(<<>>, acc), do: {:ok, Enum.reverse(acc)}

  defp parse_frames(<<len::16-little, rest::binary>>, acc) when len > 0 and byte_size(rest) >= len do
    <<op, payload::binary-size(^len - 1), rest::binary>> = rest

    case parse_one(op, payload) do
      :error -> :error
      msg -> parse_frames(rest, [msg | acc])
    end
  end

  defp parse_frames(_, _), do: :error

  defp parse_one(0x01, <<n, name::binary-size(n)>>) do
    if String.valid?(name), do: {:hello, name}, else: :error
  end

  defp parse_one(0x02, <<seq::32-little, dx::float-32-little, dy::float-32-little>>), do: {:move, seq, dx, dy}
  defp parse_one(0x03, <<seq::32-little>>), do: {:use, seq}
  defp parse_one(0x04, <<seq::32-little, layer>>), do: {:layer, seq, layer}
  # the farming messages (DESIGN.md, "Extension messages"); a malformed one is ignored like any 0xA0+ opcode
  defp parse_one(0xA2, <<tx::32-signed-little, ty::32-signed-little, crop>>), do: {:plant, tx, ty, crop}
  defp parse_one(0xA3, <<tx::32-signed-little, ty::32-signed-little, grace>>) when grace in 0..1, do: {:water, tx, ty, grace == 1}
  defp parse_one(0xA4, <<tx::32-signed-little, ty::32-signed-little>>), do: {:harvest, tx, ty}
  defp parse_one(0xA5, <<shop>>), do: {:sell, shop}
  defp parse_one(0xA6, <<kind, item, count::16-little>>), do: {:buy, kind, item, count}
  defp parse_one(0xA8, <<n, text::binary-size(n)>>) when n in 1..120, do: {:chat, text}
  defp parse_one(op, _) when op >= 0xA0, do: :ext
  defp parse_one(_, _), do: :error

  @doc "Frame builders for the client side (tests and tools)."
  def chat_frame(text), do: <<2 + byte_size(text)::16-little, 0xA8, byte_size(text), text::binary>>
  def plant_frame(tx, ty, crop), do: <<10::16-little, 0xA2, tx::32-signed-little, ty::32-signed-little, crop>>
  def water_frame(tx, ty, grace \\ false),
    do: <<10::16-little, 0xA3, tx::32-signed-little, ty::32-signed-little, if(grace, do: 1, else: 0)>>
  def harvest_frame(tx, ty), do: <<9::16-little, 0xA4, tx::32-signed-little, ty::32-signed-little>>
  def sell_frame(shop), do: <<2::16-little, 0xA5, shop>>
  def buy_frame(kind, item, count), do: <<5::16-little, 0xA6, kind, item, count::16-little>>

  def hello_frame(name), do: <<2 + byte_size(name)::16-little, 0x01, byte_size(name), name::binary>>
  def move_frame(seq, dx, dy), do: <<13::16-little, 0x02, seq::32-little, dx::float-32-little, dy::float-32-little>>
  def use_frame(seq), do: <<5::16-little, 0x03, seq::32-little>>
  def layer_frame(seq, layer), do: <<6::16-little, 0x04, seq::32-little, layer>>

  # ------------------------------------------------------------------ datagrams

  @doc """
  Parse a datagram: `{:hello, nonce}`, `{:connect, nonce, cookie}`, `{:bye, session}`,
  `{:data, session, ack, rels}` (rels = `[{seq, body}]`), or `:ignore` for anything else.
  """
  def parse_datagram(<<1, nonce::64-little, _::binary>> = d) when byte_size(d) >= @hello_min, do: {:hello, nonce}
  def parse_datagram(<<3, nonce::64-little, cookie::64-little, _::binary>>), do: {:connect, nonce, cookie}
  def parse_datagram(<<6, session::32-little, _::binary>>), do: {:bye, session}

  def parse_datagram(<<5, session::32-little, ack::32-little, _tick::32-little, _rel_next::32-little, _seg, _nseg, nrel::16-little, rest::binary>>) do
    case parse_rels(rest, nrel, []) do
      {:ok, rels} -> {:data, session, ack, rels}
      :error -> :ignore
    end
  end

  def parse_datagram(_), do: :ignore

  @doc """
  `parse_datagram/1` for the shard's hot path. The common datagram of a walking client, a DATA with one
  reliable message that holds one MOVE (and maybe an unreliable tail, which `{:data, ...}` ignores too),
  comes back as `{:move_data, session, ack, seq, move_seq, dx, dy}` (`seq`: the reliable number) without the
  list, the sub-binary and the second parse of the frame; everything else, a NaN direction included, is
  what `parse_datagram/1` answers.
  """
  def parse_hot(
        <<5, session::32-little, ack::32-little, _tick::32-little, _rel_next::32-little, _seg, _nseg, 1::16-little, seq::32-little,
          15::16-little, 13::16-little, 0x02, mseq::32-little, dx::float-32-little, dy::float-32-little, _::binary>>
      ),
      do: {:move_data, session, ack, seq, mseq, dx, dy}

  def parse_hot(d), do: parse_datagram(d)

  defp parse_rels(_, 0, acc), do: {:ok, Enum.reverse(acc)}

  defp parse_rels(<<seq::32-little, len::16-little, body::binary-size(len), rest::binary>>, n, acc),
    do: parse_rels(rest, n - 1, [{seq, body} | acc])

  defp parse_rels(_, _, _), do: :error

  def challenge(nonce, cookie), do: <<2, nonce::64-little, cookie::64-little>>
  def accept(nonce, session), do: <<4, nonce::64-little, session::32-little>>
  def bye(session), do: <<6, session::32-little>>

  @doc """
  Pack one session's tick into datagrams of at most 1,400 bytes. Every datagram carries the tick
  and the total number of datagrams (`nseg`), the reliable messages first, then this tick's STATE
  records (split across datagrams by record), then TICK_END last.

    * `rels`: `[{seq, body}]` reliable messages to send now (new ones and resends)
    * `records`: STATE records, each a 13-byte binary
    * `tick_end`: the whole TICK_END frame

  Returns a list of iodata, one per datagram.
  """
  def pack_tick(session, ack, tick, rel_next, rels, records, tick_end),
    do: pack_tick_spans(session, ack, tick, rel_next, rels, Enum.map(records, &{1, &1}), tick_end)

  @doc """
  Like `pack_tick/7`, with the STATE records given as slices `[{count, binary}]`, each binary
  holding `count` whole 13-byte records (a slice is cut where a datagram fills up).
  `seg` (the pool's `NF_PADSEG`, see `c_src/sess_core.c`): records stop at that size, and a datagram
  that another follows and is at most 16 bytes short of it is filled with zeros.
  """
  def pack_tick_spans(session, ack, tick, rel_next, rels, spans, tick_end, seg \\ nil) do
    cur = {[], 0, [], @data_hdr}
    {closed, cur} = Enum.reduce(rels, {[], cur}, &add_rel(&1, &2, seg))
    {closed, cur} = add_spans(spans, tick, closed, cur, seg)
    {closed, cur} = add_tick_end(tick_end, closed, cur, seg)
    dgrams = Enum.reverse([cur | closed])
    nseg = length(dgrams)

    dgrams
    |> Enum.with_index()
    |> Enum.map(fn {{rel, nrel, unrel, _size}, seg} ->
      [
        <<5, session::32-little, ack::32-little, tick::32-little, rel_next::32-little, seg, nseg, nrel::16-little>>,
        Enum.reverse(rel),
        Enum.reverse(unrel)
      ]
    end)
  end

  # a datagram under construction: {reliable entries (reversed), count, unreliable frames (reversed), size}
  defp add_rel({seq, body}, {closed, {_, nrel, unrel, size} = cur}, seg) do
    need = @rel_hdr + byte_size(body)

    {closed, {rel, nrel, unrel, size}} =
      if size + need > @dgram_max and (nrel > 0 or unrel != []) do
        {[pad(cur, seg) | closed], {[], 0, [], @data_hdr}}
      else
        {closed, cur}
      end

    {closed, {[[<<seq::32-little, byte_size(body)::16-little>>, body] | rel], nrel + 1, unrel, size + need}}
  end

  defp pad({rel, nrel, unrel, size}, seg) when seg != nil and size < seg and seg - size <= 16,
    do: {rel, nrel, [<<0::size((seg - size) * 8)>> | unrel], seg}

  defp pad(cur, _seg), do: cur

  defp add_spans([], _tick, closed, cur, _seg), do: {closed, cur}

  defp add_spans(spans, tick, closed, {rel, nrel, unrel, size} = cur, seg) do
    # a STATE frame has a 9-byte header, then 13 bytes a record
    fit = div((seg || @dgram_max) - size - 9, 13)

    if fit <= 0 do
      add_spans(spans, tick, [pad(cur, seg) | closed], {[], 0, [], @data_hdr}, seg)
    else
      {taken, k, later} = take_records(spans, fit, [], 0)
      frame = [<<1 + 4 + 2 + 13 * k::16-little, 0x82, tick::32-little, k::16-little>> | :lists.reverse(taken)]
      add_spans(later, tick, closed, {rel, nrel, [frame | unrel], size + 9 + 13 * k}, seg)
    end
  end

  defp take_records([], _fit, acc, k), do: {acc, k, []}
  defp take_records(spans, fit, acc, k) when k >= fit, do: {acc, k, spans}

  defp take_records([{n, bin} | rest], fit, acc, k) do
    room = fit - k

    if n <= room do
      take_records(rest, fit, [bin | acc], k + n)
    else
      {[binary_part(bin, 0, room * 13) | acc], fit, [{n - room, binary_part(bin, room * 13, (n - room) * 13)} | rest]}
    end
  end

  defp add_tick_end(frame, closed, {rel, nrel, unrel, size} = cur, seg) do
    need = byte_size(frame)

    if size + need > @dgram_max do
      {[pad(cur, seg) | closed], {[], 0, [frame], @data_hdr + need}}
    else
      {closed, {rel, nrel, [frame | unrel], size + need}}
    end
  end

  @doc """
  Group whole frames (binaries) into reliable message bodies of at most 1,300 bytes, cut at
  frame boundaries. A frame larger than that gets a body of its own.
  """
  def split_frames(frames) do
    {chunks, cur, _size} =
      Enum.reduce(frames, {[], [], 0}, fn f, {chunks, cur, size} ->
        n = byte_size(f)

        if cur != [] and size + n > @rel_max do
          {[Enum.reverse(cur) |> IO.iodata_to_binary() | chunks], [f], n}
        else
          {chunks, [f | cur], size + n}
        end
      end)

    chunks = if cur == [], do: chunks, else: [cur |> Enum.reverse() |> IO.iodata_to_binary() | chunks]
    Enum.reverse(chunks)
  end
end
