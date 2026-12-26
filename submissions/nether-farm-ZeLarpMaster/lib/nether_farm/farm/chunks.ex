defmodule NetherFarm.Farm.Chunks do
  @moduledoc """
  The tiles of the chunks one stripe owns, as plain data: `act/4`, `view/4`, `gone/4`, `run_due/2` and
  `flush/2` take the state and a time and return the new state and the messages to send
  (`[{pid, message}]`). Nothing here sends or sleeps, so a test drives it with injected ticks.

  A chunk is 8 x 8 tiles of 25 units, keyed by `{cx, cy}` in a map (the key space is unbounded). It
  holds its tiles (`idx = ly * 8 + lx` => `Tile`) and its viewers (`{shard pid, slot}` => `{player id,
  sent?}`): the sessions that were sent its snapshot and get its changes. Only chunks that hold tiles
  are in the native set (`ViewNif.farm_chunk/3`) the shards poll, so a chunk with no tiles is never
  tracked by a viewer and never sent.

  Growth has no scan: a tile that is planted gets one entry `{time, ref, kind, tx, ty}` in the `due`
  set (a stage change; at ripeness a rot warning and the rot itself), and `run_due/2` pops what is due.
  A tile's `ref` changes whenever it is rescheduled, so an old entry is recognised and skipped. A crop's
  stage is a function of the tick: nothing runs between entries.

  The Blessing lands on crops too: while a stripe holds tiles it has one `:land` entry (ref 0) at the next
  period boundary. It replays the seeded path itself (`path`, a `NetherFarm.Hotspot` made from the same
  seed and terrain as the coordinator's) and, at each landing, ripens every growing crop within
  the landing radius of the new centre. A stripe with no tiles schedules no more landings,
  so an empty farm costs nothing, and nothing here ever makes a tick wait.

  Messages out (all to shard pids):
    `{:farm_res, slot, id, client_op, {:reject, reason, request} | {:harvested, crop, blessed?} |
        {:helped, crop} | {:skipped, request}}`
    `{:farm_out, [{slot, id, frame}]}`      CHUNK / CHUNK_DROP / TILES frames for sessions
    `{:farm_freed, slot, id}`               the owner's tile was freed by rot
  """

  import Bitwise

  alias NetherFarm.{Core, Hotspot, ViewNif, Wire}
  alias NetherFarm.Farm.{Balance, Stripe}

  @side 8
  # bit 0 is set on every live tile (a freed tile is all zeros), then watered, rotting, blessed
  @dug 1
  @watered 2
  @rotting 4
  @blessed 8
  # stage changes handled in one `run_due/2` call before it yields (the stripe asks again)
  @due_batch 4_000

  defmodule Tile do
    @moduledoc false
    # opid / oslot: the owner's shard process and slot, to tell it when the tile is freed
    defstruct crop: 0, stage: 0, flags: 1, owner: 0, next: 0, waters: [], ref: 0, opid: nil, oslot: 0
  end

  # tiles: how many tiles the stripe holds; land_at: the tick of the `:land` entry in `due`, or nil;
  # path: the Blessing's path (nil: no landings, for tests that need none)
  defstruct chunks: %{}, due: :gb_sets.new(), seq: 0, dirty: %{}, freed: [], tiles: 0, path: nil, land_at: nil

  def new(path \\ nil), do: %__MODULE__{path: path}

  @doc "Where the stripe thinks the Blessing is: `{period, x, y}`, or nil without a path."
  def blessing(%{path: nil}), do: nil
  def blessing(%{path: h}), do: {h.k, h.x, h.y}

  def chunk_of(tx, ty), do: {Integer.floor_div(tx, @side), Integer.floor_div(ty, @side)}
  def idx_of(tx, ty), do: Integer.mod(ty, @side) * @side + Integer.mod(tx, @side)
  def tile_xy({cx, cy}, idx), do: {cx * @side + rem(idx, @side), cy * @side + div(idx, @side)}

  @doc "The tile at `{tx, ty}`, or nil."
  def tile(st, tx, ty) do
    case Map.get(st.chunks, chunk_of(tx, ty)) do
      nil -> nil
      c -> Map.get(c.tiles, idx_of(tx, ty))
    end
  end

  @doc "How many chunks hold tiles, and how many tiles in all."
  def counts(st) do
    held = for {_, c} <- st.chunks, map_size(c.tiles) > 0, do: map_size(c.tiles)
    {length(held), Enum.sum(held)}
  end

  def viewers(st, ck), do: st.chunks |> Map.get(ck, %{viewers: %{}}) |> Map.fetch!(:viewers)

  # ------------------------------------------------------------------ actions

  @doc """
  One accepted request of a player (`from = {pid, slot, id}`) at tick `now`:
  `{:plant, tx, ty, crop}`, `{:water, tx, ty, grace?, named?}` or `{:harvest, tx, ty, named?}`.
  `named?` is true for the tile the player named and false for the others its tool's pattern reaches:
  only the named tile answers a reject, the others are skipped without a word (but a watering that was
  to spend grace answers `{:skipped, request}` so the shard gives the grace back).
  The reach, plot cap, seed, terrain, grace and rate checks were the shard's. Answers only a reject, a
  harvest or a helper's reward; the changes reach the viewers through `flush/2`.
  """
  def act(st, now, from, req) do
    {st, _} = run_due(st, now)
    {st, out} = do_act(st, now, from, req)
    {ensure_landing(st, now), out}
  end

  defp do_act(st, now, {pid, slot, id}, {:plant, tx, ty, crop} = req) do
    case tile(st, tx, ty) do
      nil ->
        t = %Tile{crop: crop, owner: id, opid: pid, oslot: slot, flags: @dug, next: now + Balance.stage_ticks(crop)}
        {st, t} = schedule(st, t, tx, ty, [{t.next, :stage}])
        {put_tile(st, tx, ty, t), []}

      _ ->
        {st, [reject(pid, slot, id, 0xA2, 35, req)]}
    end
  end

  defp do_act(st, now, {pid, slot, id}, {:water, tx, ty, grace?, named?} = req) do
    case tile(st, tx, ty) do
      %Tile{crop: c, stage: s, waters: w, owner: o} = t when c != 0 and s < 3 ->
        # grace is her light, not a watering: it ripens the crop whoever already watered it
        if not grace? and (id in w or length(w) >= Balance.waters_per_stage()) do
          {st, nothing_to_water(pid, slot, id, req, grace?, named?)}
        else
          st =
            if grace? do
              ripen(st, now, tx, ty, t)
            else
              left = max(t.next - now, 0)
              t = %{t | waters: [id | w], flags: t.flags ||| @watered, next: now + max(div(left * (1000 - Balance.water_cut()), 1000), 1)}
              {st, t} = schedule(st, t, tx, ty, [{t.next, :stage}])
              put_tile(st, tx, ty, t)
            end

          helped = if o != id, do: [{pid, {:farm_res, slot, id, 0xA3, {:helped, c}}}], else: []
          {st, helped}
        end

      _ ->
        {st, nothing_to_water(pid, slot, id, req, grace?, named?)}
    end
  end

  defp do_act(st, _now, {pid, slot, id}, {:harvest, tx, ty, named?} = req) do
    case tile(st, tx, ty) do
      %Tile{owner: ^id, stage: 3} = t ->
        {del_tile(st, tx, ty), [{pid, {:farm_res, slot, id, 0xA4, {:harvested, t.crop, band(t.flags, @blessed) != 0}}}]}

      %Tile{owner: ^id} when named? ->
        {st, [reject(pid, slot, id, 0xA4, 37, req)]}

      _ when named? ->
        {st, [reject(pid, slot, id, 0xA4, 33, req)]}

      _ ->
        {st, []}
    end
  end

  @doc """
  A grace watering's walk over its pattern (`tiles`, the named one first) at tick `now`, for the tiles `idx`'s
  stripe owns, from the front of the list: each growing crop met is ripened (and its owner's helper paid) and
  takes one of `budget`; a tile with nothing growing costs nothing. Stops at the first tile of another stripe
  or when the budget is used up. Returns `{st, out, rest_tiles, budget, ripened}`; the stripe passes the rest on.
  """
  def grace(st, now, {pid, slot, id}, tiles, budget, idx, ripened) do
    {st, _} = run_due(st, now)
    {st, out, rest, budget, ripened} = grace_walk(st, now, pid, slot, id, tiles, budget, idx, ripened, [])
    {ensure_landing(st, now), out, rest, budget, ripened}
  end

  defp grace_walk(st, _now, _pid, _slot, _id, rest, 0, _idx, ripened, out), do: {st, out, rest, 0, ripened}
  defp grace_walk(st, _now, _pid, _slot, _id, [] = rest, budget, _idx, ripened, out), do: {st, out, rest, budget, ripened}

  defp grace_walk(st, now, pid, slot, id, [{tx, ty} | more] = rest, budget, idx, ripened, out) do
    if Stripe.stripe_of(chunk_of(tx, ty)) != idx do
      {st, out, rest, budget, ripened}
    else
      case tile(st, tx, ty) do
        %Tile{crop: c, stage: s, owner: o} = t when c != 0 and s < 3 ->
          st = ripen(st, now, tx, ty, t)
          out = if o != id, do: [{pid, {:farm_res, slot, id, 0xA3, {:helped, c}}} | out], else: out
          grace_walk(st, now, pid, slot, id, more, budget - 1, idx, ripened + 1, out)

        _ ->
          grace_walk(st, now, pid, slot, id, more, budget, idx, ripened, out)
      end
    end
  end

  defp nothing_to_water(pid, slot, id, req, _grace?, true), do: [reject(pid, slot, id, 0xA3, 38, req)]
  defp nothing_to_water(pid, slot, id, req, true, false), do: [{pid, {:farm_res, slot, id, 0xA3, {:skipped, req}}}]
  defp nothing_to_water(_pid, _slot, _id, _req, false, false), do: []

  defp reject(pid, slot, id, op, reason, req), do: {pid, {:farm_res, slot, id, op, {:reject, reason, req}}}

  # ------------------------------------------------------------------ viewers

  @doc """
  The sessions' chunk enters (op 1) and drops (op 2): `[{slot, id, op, cx, cy}]` from the shard `pid`.
  An enter is answered with the chunk's snapshot (when it holds tiles); a drop with CHUNK_DROP
  (when a snapshot was sent). Both go through the stripe, in order with the chunk's TILES.
  """
  def view(st, _now, pid, events) do
    {st, out} =
      Enum.reduce(events, {st, []}, fn {slot, id, op, cx, cy}, {st, out} ->
        ck = {cx, cy}
        c = Map.get(st.chunks, ck, new_chunk())

        case op do
          1 ->
            if map_size(c.tiles) > 0 do
              frame = snapshot(ck, c)
              c = %{c | viewers: Map.put(c.viewers, {pid, slot}, {id, true})}
              {%{st | chunks: Map.put(st.chunks, ck, c)}, [{pid, slot, id, frame} | out]}
            else
              c = %{c | viewers: Map.put(c.viewers, {pid, slot}, {id, false})}
              {%{st | chunks: Map.put(st.chunks, ck, c)}, out}
            end

          2 ->
            case Map.get(c.viewers, {pid, slot}) do
              {^id, sent} ->
                c = %{c | viewers: Map.delete(c.viewers, {pid, slot})}
                out = if sent, do: [{pid, slot, id, Wire.chunk_drop(cx, cy)} | out], else: out
                {put_chunk(st, ck, c), out}

              _ ->
                {st, out}
            end
        end
      end)

    {st, group(out)}
  end

  @doc "A session left: forget it as a viewer of the chunks `held` (a list of `{cx, cy}`)."
  def gone(st, pid, slot, id, held) do
    Enum.reduce(held, st, fn ck, st ->
      case Map.get(st.chunks, ck) do
        nil ->
          st

        c ->
          case Map.get(c.viewers, {pid, slot}) do
            {^id, _} -> put_chunk(st, ck, %{c | viewers: Map.delete(c.viewers, {pid, slot})})
            _ -> st
          end
      end
    end)
  end

  # ------------------------------------------------------------------ time

  @doc "Run every entry due at `now` (at most a batch); `{state, more?}`: more is true when entries are still due."
  def run_due(st, now), do: run_due(st, now, [], @due_batch)

  defp run_due(st, now, freed, budget) do
    case :gb_sets.is_empty(st.due) do
      true -> {notify(st, freed), false}
      false ->
        {{time, ref, kind, tx, ty} = _e, due} = :gb_sets.take_smallest(st.due)

        cond do
          time > now -> {notify(st, freed), false}
          budget == 0 -> {notify(st, freed), true}
          kind == :land ->
            run_due(land(%{st | due: due}, time), now, freed, budget - 1)

          true ->
            st = %{st | due: due}

            case tile(st, tx, ty) do
              %Tile{ref: ^ref} = t ->
                {st, freed} = fire(st, kind, time, tx, ty, t, freed)
                run_due(st, now, freed, budget - 1)

              _ ->
                run_due(st, now, freed, budget - 1)
            end
        end
    end
  end

  defp fire(st, :stage, time, tx, ty, t, freed), do: {advance(st, time, tx, ty, t), freed}

  defp fire(st, :warn, _time, tx, ty, t, freed), do: {put_tile(st, tx, ty, %{t | flags: t.flags ||| @rotting}), freed}

  defp fire(st, :rot, _time, tx, ty, t, freed),
    do: {del_tile(st, tx, ty), [{t.opid, t.oslot, t.owner} | freed]}

  # a crop's stage ends at `time` because its time ran out: the next stage, or ripeness
  defp advance(st, time, tx, ty, %Tile{} = t) do
    if t.stage + 1 == 3 do
      ripen(st, time, tx, ty, t, false)
    else
      t = %{t | stage: t.stage + 1, waters: [], flags: band(t.flags, bnot(@watered))}
      t = %{t | next: time + Balance.stage_ticks(t.crop)}
      {st, t} = schedule(st, t, tx, ty, [{t.next, :stage}])
      put_tile(st, tx, ty, t)
    end
  end

  # her light (a watering with grace, or the Blessing landing on the crop; `blessed?` is false for plain growth) takes a growing crop straight to
  # ripe, whatever its stage, and blesses it until harvest; its rot entries start at `time`
  defp ripen(st, time, tx, ty, %Tile{} = t, blessed? \\ true) do
    flags = band(t.flags, bnot(@watered))
    t = %{t | stage: 3, waters: [], flags: if(blessed?, do: flags ||| @blessed, else: flags), next: time + Balance.rot_ticks()}
    {st, t} = schedule(st, t, tx, ty, [{time + Balance.rot_warn_ticks(), :warn}, {t.next, :rot}])
    put_tile(st, tx, ty, t)
  end

  # one `:land` entry at the next period boundary while the stripe holds tiles and has none queued
  defp ensure_landing(%{path: path, tiles: n, land_at: nil} = st, now) when path != nil and n > 0 do
    at = (div(now, Core.hotspot_every()) + 1) * Core.hotspot_every()
    %{st | land_at: at, due: :gb_sets.add({at, 0, :land, 0, 0}, st.due)}
  end

  defp ensure_landing(st, _now), do: st

  # the Blessing lands at tick `time` (a period boundary): every growing crop within the radius of its new
  # centre ripens at once, blessed. Looks at the tiles of the square around the centre, whichever stripe owns them.
  defp land(st, time) do
    st = %{st | land_at: nil}

    if st.tiles == 0 do
      st
    else
      path = Hotspot.seek(st.path, div(time, Core.hotspot_every()))
      st = %{st | path: path}
      r = Balance.landing_radius()
      tile_size = 25.0
      {x0, x1} = {trunc((path.x - r) / tile_size), trunc((path.x + r) / tile_size)}
      {y0, y1} = {trunc((path.y - r) / tile_size), trunc((path.y + r) / tile_size)}

      st =
        for tx <- x0..x1, ty <- y0..y1, reduce: st do
          st ->
            dx = (tx + 0.5) * tile_size - path.x
            dy = (ty + 0.5) * tile_size - path.y

            case tile(st, tx, ty) do
              %Tile{crop: c, stage: s} = t when c != 0 and s < 3 and dx * dx + dy * dy <= r * r -> ripen(st, time, tx, ty, t)
              _ -> st
            end
        end

      ensure_landing(st, time)
    end
  end

  defp notify(st, []), do: st
  defp notify(st, freed), do: %{st | freed: freed ++ st.freed}

  @doc "The messages for the owners whose tiles were freed by rot since the last call."
  def take_freed(%{freed: []} = st), do: {st, []}

  def take_freed(st),
    do: {%{st | freed: []}, for({opid, oslot, owner} <- st.freed, opid != nil, do: {opid, {:farm_freed, oslot, owner}})}

  @doc "The tick of the earliest entry (valid or not), or nil."
  def next_due(st) do
    case :gb_sets.is_empty(st.due) do
      true -> nil
      false -> elem(:gb_sets.smallest(st.due), 0)
    end
  end

  # ------------------------------------------------------------------ changes out

  @doc "TILES to every viewer of the chunks changed since the last flush (a snapshot to one that has none yet)."
  def flush(st, now) do
    {st, out} =
      Enum.reduce(st.dirty, {st, []}, fn {ck, changes}, {st, out} ->
        case Map.get(st.chunks, ck) do
          nil ->
            {st, out}

          c ->
            entries = changes |> Enum.sort() |> Enum.map(&elem(&1, 1))
            tiles_frame = Wire.tiles(now, entries)
            snap = snapshot(ck, c)

            {viewers, out} =
              Enum.reduce(c.viewers, {c.viewers, out}, fn {{pid, slot}, {id, sent}}, {vs, out} ->
                cond do
                  sent -> {vs, [{pid, slot, id, tiles_frame} | out]}
                  map_size(c.tiles) == 0 -> {vs, out}
                  true -> {Map.put(vs, {pid, slot}, {id, true}), [{pid, slot, id, snap} | out]}
                end
              end)

            {put_chunk(st, ck, %{c | viewers: viewers}), out}
        end
      end)

    {%{st | dirty: %{}}, group(out)}
  end

  def dirty?(st), do: map_size(st.dirty) > 0

  # ------------------------------------------------------------------ internals

  defp new_chunk, do: %{tiles: %{}, viewers: %{}}

  defp group(out) do
    out
    |> :lists.reverse()
    |> Enum.group_by(&elem(&1, 0), fn {_, slot, id, frame} -> {slot, id, frame} end)
    |> Enum.map(fn {pid, items} -> {pid, {:farm_out, items}} end)
  end

  defp snapshot({cx, cy} = _ck, c) do
    tiles =
      c.tiles
      |> Enum.sort()
      |> Enum.map(fn {idx, t} -> {idx, t.crop, t.stage, t.flags, t.owner, t.next} end)

    Wire.chunk(cx, cy, tiles)
  end

  # a new `ref` for the tile at `{tx, ty}` and one due entry per `{time, kind}`
  defp schedule(st, %Tile{} = t, tx, ty, entries) do
    ref = st.seq + 1
    due = Enum.reduce(entries, st.due, fn {time, kind}, due -> :gb_sets.add({time, ref, kind, tx, ty}, due) end)
    {%{st | seq: ref, due: due}, %{t | ref: ref}}
  end

  defp put_chunk(st, ck, c) do
    if map_size(c.tiles) == 0 and map_size(c.viewers) == 0,
      do: %{st | chunks: Map.delete(st.chunks, ck)},
      else: %{st | chunks: Map.put(st.chunks, ck, c)}
  end

  defp put_tile(st, tx, ty, %Tile{} = t) do
    ck = chunk_of(tx, ty)
    idx = idx_of(tx, ty)
    c = Map.get(st.chunks, ck, new_chunk())
    was_empty = map_size(c.tiles) == 0
    added = if Map.has_key?(c.tiles, idx), do: 0, else: 1
    c = %{c | tiles: Map.put(c.tiles, idx, t)}
    if was_empty, do: ViewNif.farm_chunk(elem(ck, 0), elem(ck, 1), true)
    entry = Wire.tile_entry(tx, ty, t.crop, t.stage, t.flags, t.owner, t.next)
    %{st | chunks: Map.put(st.chunks, ck, c), tiles: st.tiles + added, dirty: mark(st.dirty, ck, idx, entry)}
  end

  defp del_tile(st, tx, ty) do
    ck = chunk_of(tx, ty)
    idx = idx_of(tx, ty)

    case Map.get(st.chunks, ck) do
      nil ->
        st

      c ->
        removed = if Map.has_key?(c.tiles, idx), do: 1, else: 0
        c = %{c | tiles: Map.delete(c.tiles, idx)}
        if map_size(c.tiles) == 0, do: ViewNif.farm_chunk(elem(ck, 0), elem(ck, 1), false)
        entry = Wire.tile_entry(tx, ty, 0, 0, 0, 0, 0)
        st = put_chunk(st, ck, c)
        %{st | tiles: st.tiles - removed, dirty: mark(st.dirty, ck, idx, entry)}
    end
  end

  defp mark(dirty, ck, idx, entry), do: Map.update(dirty, ck, %{idx => entry}, &Map.put(&1, idx, entry))
end
