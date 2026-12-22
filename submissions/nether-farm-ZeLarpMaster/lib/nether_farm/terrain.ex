defmodule NetherFarm.Terrain do
  @moduledoc """
  Which layers may stand where. A terrain is a plain term the movement code passes around:

    * `:open` is the open map: every cell allows layer 0 only (no terrain.txt).
    * `{:sparse, cells}` is the open map with some cells overridden (`%{{col, row} => mask}`).
      Tests use it.
    * `{:grid, masks, free, hot}` is a real map from a terrain.txt (docs/CORE.md -> Terrain):
      `masks` is a binary of 400 x 400 bytes (row-major, one allowed-layers bitmask per cell: the
      exact binary `ViewNif.p1_terrain/1` takes), `free` the layers every new player has, `hot` the
      layers the hotspot may land in.

  A cell is 25 x 25 units and a mask is a bitmask of the allowed layers (bit 0 = layer 0).
  The map file is read by `load/1` (at boot, in `NetherFarm.Application`), which refuses an invalid
  map the way the bots do (`crates/common/src/map.rs`).
  """

  import Bitwise

  @cell 25.0
  @grid 400
  @max_blocked 0.20
  @window 10

  def open, do: :open
  def sparse(cells) when is_map(cells), do: {:sparse, cells}

  @doc "Does the cell of `(x, y)` allow `layer`?"
  def allowed?(:open, _x, _y, layer), do: layer == 0

  def allowed?({:sparse, cells}, x, y, layer) do
    mask = Map.get(cells, cell_of(x, y), 1)
    band(mask, bsl(1, layer)) != 0
  end

  def allowed?({:grid, masks, _free, _hot}, x, y, layer) do
    {c, r} = cell_of(x, y)
    band(:binary.at(masks, r * @grid + c), bsl(1, layer)) != 0
  end

  @doc "Is `layer` one every new player has? (Only a map's `free` header locks layers.)"
  def free?({:grid, _masks, free, _hot}, layer), do: layer < 4 and band(free, bsl(1, layer)) != 0
  def free?(_terrain, layer), do: layer < 4

  @doc "The 160,000 allowed-layer masks for `ViewNif.p1_terrain/1` (the open map: every cell `1`)."
  def masks({:grid, masks, _free, _hot}), do: masks
  def masks(:open), do: :binary.copy(<<1>>, @grid * @grid)

  def masks({:sparse, cells}) do
    base = :binary.copy(<<1>>, @grid * @grid)

    Enum.reduce(cells, base, fn {{c, r}, mask}, acc ->
      i = r * @grid + c
      <<pre::binary-size(^i), _, post::binary>> = acc
      <<pre::binary, mask, post::binary>>
    end)
  end

  @doc "May the hotspot land at this (f64) point? (A hotspot layer's cell; the open map: layer 0.)"
  def hotspot_ok?(terrain, x, y) do
    {c, r} = hot_cell_of(x, y)
    hot_cell?(terrain, c, r)
  end

  # the cell of an f64 point for the hotspot: floor(v / 25) clamped (the movement uses f32: `cell_of/2`)
  defp hot_cell_of(x, y), do: {hot_cell(x), hot_cell(y)}
  defp hot_cell(v), do: v |> Kernel./(@cell) |> Float.floor() |> trunc() |> max(0) |> min(@grid - 1)

  defp hot_cell?(:open, _c, _r), do: true
  defp hot_cell?({:sparse, cells}, c, r), do: band(Map.get(cells, {c, r}, 1), 1) != 0
  defp hot_cell?({:grid, masks, _free, hot}, c, r), do: band(:binary.at(masks, r * @grid + c), hot) != 0

  @doc """
  The hotspot's fallback when its 1,000 draws all missed (`TerrainMap::snap_hotspot`): the point
  itself if its cell is a hotspot cell, else the centre of the nearest one (straight-line distance
  from the point in f64, a tie to the lower cell index `row * 400 + col`).
  """
  def snap_hotspot(terrain, x, y) do
    {c0, r0} = hot_cell_of(x, y)

    if hot_cell?(terrain, c0, r0) do
      {x, y}
    else
      case nearest(terrain, x, y, c0, r0, 1, nil) do
        nil -> {x, y}
        {_d, i} -> {(rem(i, @grid) + 0.5) * @cell, (div(i, @grid) + 0.5) * @cell}
      end
    end
  end

  # rings of cells around (c0, r0); every cell of ring n is at least (n - 0.5) cells from the point
  defp nearest(_terrain, _x, _y, _c0, _r0, ring, best) when ring >= @grid, do: best

  defp nearest(terrain, x, y, c0, r0, ring, best) do
    if best != nil and (ring - 0.5) * @cell > elem(best, 0) do
      best
    else
      best =
        for r <- max(r0 - ring, 0)..min(r0 + ring, @grid - 1)//1,
            c <- max(c0 - ring, 0)..min(c0 + ring, @grid - 1)//1,
            abs(r - r0) == ring or abs(c - c0) == ring,
            hot_cell?(terrain, c, r),
            reduce: best do
          acc ->
            dx = (c + 0.5) * @cell - x
            dy = (r + 0.5) * @cell - y
            d = :math.sqrt(dx * dx + dy * dy)
            i = r * @grid + c

            case acc do
              {bd, bi} when bd < d or (bd == d and bi < i) -> acc
              _ -> {d, i}
            end
        end

      nearest(terrain, x, y, c0, r0, ring + 1, best)
    end
  end

  @doc "The centre of the first cell (row-major) that allows `layer`; a last resort for spawning."
  def first_cell_centre(terrain, layer) do
    i = terrain |> masks() |> :binary.bin_to_list() |> Enum.find_index(&(band(&1, bsl(1, layer)) != 0)) || 0
    {(rem(i, @grid) + 0.5) * @cell, (div(i, @grid) + 0.5) * @cell}
  end

  @doc "`{col, row}` of a position: `floor(x / 25)` computed in f32, clamped to 0..399."
  def cell_of(x, y), do: {cell(x), cell(y)}

  defp cell(v) do
    c = trunc(NetherFarm.Core.f32(v / @cell))
    c |> max(0) |> min(@grid - 1)
  end

  # ---------------------------------------------------------------- the map file

  @doc """
  Read a terrain.txt: `{:ok, terrain}` or `{:error, reasons}` (the parse error, or the failed rules).
  """
  def load(path) do
    with {:ok, text} <- File.read(path),
         {:ok, terrain} <- parse(text),
         :ok <- validate(terrain) do
      {:ok, terrain}
    else
      {:error, reason} when is_atom(reason) -> {:error, ["#{path}: #{:file.format_error(reason)}"]}
      {:error, reasons} -> {:error, Enum.map(List.wrap(reasons), &"#{path}: #{&1}")}
    end
  end

  @doc """
  Parse the text format (`TerrainMap::parse`): optional `free X` / `hotspot X` header lines (X one
  hex digit 1-F), then 400 lines of 400 hex digits. `\r\n` and trailing blank lines are accepted.
  """
  def parse(text) when is_binary(text) do
    lines = text |> String.split("\n") |> Enum.map(&String.trim_trailing(&1, "\r"))
    lines = lines |> Enum.reverse() |> Enum.drop_while(&(&1 == "")) |> Enum.reverse()

    with {:ok, free, hot, rows} <- headers(lines, 0xF, nil) do
      cond do
        length(rows) != @grid -> {:error, "expected #{@grid} lines, found #{length(rows)}"}
        true -> rows_to_masks(rows, free, hot || free)
      end
    end
  end

  defp headers([line | rest] = lines, free, hot) do
    case String.split(line) do
      [key, v] when key in ["free", "hotspot"] ->
        case Integer.parse(v, 16) do
          {m, ""} when m in 1..15 ->
            if key == "free", do: headers(rest, m, hot), else: headers(rest, free, m)

          _ ->
            {:error, "header line #{inspect(line)}: expected `#{key} <one hex digit 1-F>`"}
        end

      _ ->
        {:ok, free, hot, lines}
    end
  end

  defp headers([], free, hot), do: {:ok, free, hot, []}

  defp rows_to_masks(rows, free, hot) do
    rows
    |> Enum.with_index(1)
    |> Enum.reduce_while({:ok, []}, fn {row, n}, {:ok, acc} ->
      case row_masks(row) do
        {:ok, bin} -> {:cont, {:ok, [bin | acc]}}
        {:error, :length} -> {:halt, {:error, "line #{n} has #{byte_size(row)} characters, expected #{@grid}"}}
        {:error, col} -> {:halt, {:error, "line #{n} column #{col}: #{inspect(<<:binary.at(row, col - 1)>>)} is not a hex digit"}}
      end
    end)
    |> case do
      {:ok, acc} -> {:ok, {:grid, acc |> Enum.reverse() |> IO.iodata_to_binary(), free, hot}}
      error -> error
    end
  end

  defp row_masks(row) when byte_size(row) != @grid, do: {:error, :length}

  defp row_masks(row) do
    row
    |> :binary.bin_to_list()
    |> Enum.reduce_while({[], 1}, fn ch, {acc, col} ->
      case hex(ch) do
        nil -> {:halt, {:error, col}}
        d -> {:cont, {[d | acc], col + 1}}
      end
    end)
    |> case do
      {:error, col} -> {:error, col}
      {acc, _} -> {:ok, acc |> Enum.reverse() |> :binary.list_to_bin()}
    end
  end

  defp hex(ch) when ch in ?0..?9, do: ch - ?0
  defp hex(ch) when ch in ?a..?f, do: ch - ?a + 10
  defp hex(ch) when ch in ?A..?F, do: ch - ?A + 10
  defp hex(_), do: nil

  @doc """
  The map rules of docs/CORE.md -> Terrain, as `TerrainMap::validate` checks them: at most 20% of
  the cells blocked, no fully blocked aligned 10 x 10 window, every (cell, layer) state reachable
  from every other, layer 0 free, the hotspot layers free, one cell allowing a hotspot layer, and
  the free states reachable from each other through free layers only. `:ok` or `{:error, reasons}`.
  """
  def validate({:grid, masks, free, hot}) do
    cells = for <<m <- masks>>, do: m
    blocked = Enum.count(cells, &(&1 == 0))

    errs =
      [
        if(blocked > @max_blocked * @grid * @grid,
          do: "#{Float.round(100 * blocked / (@grid * @grid), 1)}% of cells are blocked ('0'); at most 20% may be"
        ),
        windows_error(masks),
        connected_error(masks, "not connected"),
        if(band(free, 1) == 0, do: "layer 0 must be free (new players spawn on it): the `free` mask needs bit 0"),
        if(band(hot, bnot(free)) != 0, do: "hotspot layers #{hex_digit(hot)} include locked layers (free is #{hex_digit(free)})"),
        if(not Enum.any?(cells, &(band(&1, hot) != 0)), do: "no cell allows a hotspot layer, so the hotspot has nowhere to land")
      ]
      |> Enum.reject(&is_nil/1)

    errs =
      if errs == [] and free != 0xF,
        do: [connected_error(restrict(masks, free), "free layers not connected")] |> Enum.reject(&is_nil/1),
        else: errs

    if errs == [], do: :ok, else: {:error, errs}
  end

  defp hex_digit(v), do: Integer.to_string(v, 16)

  defp restrict(masks, free), do: for(<<m <- masks>>, into: <<>>, do: <<band(m, free)>>)

  # an aligned 10 x 10 window with every cell blocked (the grid divides evenly: 400 = 40 x 10)
  defp windows_error(masks) do
    bad =
      for wy <- 0..(div(@grid, @window) - 1), wx <- 0..(div(@grid, @window) - 1), reduce: [] do
        acc ->
          open? =
            Enum.any?(0..(@window - 1), fn dr ->
              start = (wy * @window + dr) * @grid + wx * @window
              :binary.part(masks, start, @window) != <<0::size(@window * 8)>>
            end)

          if open?, do: acc, else: [{wx * @window, wy * @window} | acc]
      end

    case Enum.reverse(bad) do
      [] -> nil
      [{c, r} | _] = all -> "#{length(all)} aligned #{@window}x#{@window}-cell windows are fully blocked (first at column #{c}, row #{r})"
    end
  end

  # a flood fill over the (cell, layer) states (index cell * 4 + layer): 4-neighbour steps on one
  # layer, and layer switches inside a cell; every allowed state must be reached from the first one
  defp connected_error(masks, label) do
    total = for <<m <- masks>>, reduce: 0, do: (n -> n + popcount(m))

    case Enum.find_index(:binary.bin_to_list(masks), &(&1 != 0)) do
      nil ->
        if label == "not connected", do: "no cell allows any layer"

      first ->
        <<m0>> = :binary.part(masks, first, 1)
        layer0 = Enum.find(0..3, &(band(m0, bsl(1, &1)) != 0))
        seen = :atomics.new(@grid * @grid * 4, signed: false)
        :atomics.put(seen, first * 4 + layer0 + 1, 1)
        reached = flood(masks, seen, [first * 4 + layer0], 1)

        if reached != total,
          do: "#{label}: #{total - reached} of #{total} (cell, layer) states can't be reached from the first open one"
    end
  end

  defp popcount(m), do: (m &&& 1) + (m >>> 1 &&& 1) + (m >>> 2 &&& 1) + (m >>> 3 &&& 1)

  defp flood(_masks, _seen, [], count), do: count

  defp flood(masks, seen, [state | stack], count) do
    cell = state >>> 2
    layer = state &&& 3
    c = rem(cell, @grid)
    r = div(cell, @grid)
    here = :binary.at(masks, cell)

    candidates =
      for l <- 0..3, l != layer, band(here, bsl(1, l)) != 0, do: cell * 4 + l

    candidates =
      for {dc, dr} <- [{1, 0}, {-1, 0}, {0, 1}, {0, -1}],
          nc = c + dc,
          nr = r + dr,
          nc in 0..(@grid - 1),
          nr in 0..(@grid - 1),
          band(:binary.at(masks, nr * @grid + nc), bsl(1, layer)) != 0,
          reduce: candidates,
          do: (acc -> [(nr * @grid + nc) * 4 + layer | acc])

    {stack, count} =
      Enum.reduce(candidates, {stack, count}, fn s, {st, n} ->
        if :atomics.get(seen, s + 1) == 0 do
          :atomics.put(seen, s + 1, 1)
          {[s | st], n + 1}
        else
          {st, n}
        end
      end)

    flood(masks, seen, stack, count)
  end
end
