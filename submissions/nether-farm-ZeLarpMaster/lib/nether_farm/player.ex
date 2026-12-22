defmodule NetherFarm.Player do
  @moduledoc """
  A player's game state and what client messages do to it. Pure: every function takes the
  player and returns the new player plus the reliable frames to answer with.
  """

  alias NetherFarm.{Core, Movement, Terrain, Wire}

  defstruct [
    :id,
    :name,
    # the native slot (the viewer state and the record table are indexed by it)
    :slot,
    # the tick it joined (it is `fresh` in the snapshot for the next few)
    born: 0,
    x: 0.0,
    y: 0.0,
    dx: 0.0,
    dy: 0.0,
    layer: 0,
    move_seq: 0,
    last_use: nil,
    use_total: 0,
    # the tier of the last accepted USE (the farming layer's loot is made from it)
    last_outcome: nil,
    # the farming layer's state (NetherFarm.Farm.Play.State); nil outside a shard
    farm: nil
  ]

  @doc "A name from a HELLO: ASCII letters, digits and `space _ - .` only, at most 16 bytes."
  def clean_name(name, id) do
    kept = for <<c <- name>>, c in ?a..?z or c in ?A..?Z or c in ?0..?9 or c in [?\s, ?_, ?-, ?.], into: "", do: <<c>>
    kept = String.trim(kept)
    if kept == "" or byte_size(kept) > 16, do: "farmer#{id}", else: kept
  end

  @doc """
  A random spawn on a cell that allows layer 0 (a point drawn again while its cell does not; a map has
  at most 20% blocked cells, so this ends at once; after 1,000 draws anyway, the centre of the first
  layer-0 cell in row-major order).
  """
  def spawn_point(terrain, tries \\ 1000) do
    x = Core.f32(:rand.uniform() * Core.world())
    y = Core.f32(:rand.uniform() * Core.world())

    cond do
      Terrain.allowed?(terrain, x, y, 0) -> {x, y}
      tries > 1 -> spawn_point(terrain, tries - 1)
      true -> Terrain.first_cell_centre(terrain, 0)
    end
  end

  @doc "Apply one parsed client message at `tick`. Returns `{player, frames}`."
  def apply_msg(%__MODULE__{} = p, {:hello, _name}, _tick, _terrain), do: {p, [Wire.reject(0x01, 1)]}

  def apply_msg(%__MODULE__{} = p, {:move, seq, dx, dy}, _tick, _terrain) do
    {ux, uy} = Movement.unit_dir(dx, dy)
    {%{p | dx: ux, dy: uy, move_seq: seq}, []}
  end

  # at most one USE per second: counted in ticks, from the tick the previous one was applied on
  def apply_msg(%__MODULE__{last_use: last} = p, {:use, _seq}, tick, _terrain) when last != nil and tick - last < 20 do
    {p, [Wire.reject(0x03, 15)]}
  end

  def apply_msg(%__MODULE__{} = p, {:use, seq}, tick, _terrain) do
    {outcome, reward} = Core.roll_random()
    total = p.use_total + reward
    {%{p | last_use: tick, use_total: total, last_outcome: outcome}, [Wire.result(seq, outcome, total)]}
  end

  # the layer must be below 4 and allowed by the cell the player stands on (else REJECT 16, checked
  # first), and free (else REJECT 17: no message of ours unlocks a layer)
  def apply_msg(%__MODULE__{} = p, {:layer, _seq, layer}, _tick, terrain) do
    cond do
      layer >= 4 or not Terrain.allowed?(terrain, p.x, p.y, layer) -> {p, [Wire.reject(0x04, 16)]}
      not Terrain.free?(terrain, layer) -> {p, [Wire.reject(0x04, 17)]}
      true -> {%{p | layer: layer}, []}
    end
  end

  # nearby chat: the words go out through `NetherFarm.Chat` (nothing is kept on the player)
  def apply_msg(%__MODULE__{} = p, {:chat, text}, tick, _terrain), do: {p, NetherFarm.Chat.say(p, text, tick)}

  def apply_msg(%__MODULE__{} = p, :ext, _tick, _terrain), do: {p, []}

  @doc "Move one tick in the last direction."
  def move(%__MODULE__{dx: dx, dy: dy} = p, _terrain) when dx == 0.0 and dy == 0.0, do: p

  def move(%__MODULE__{} = p, terrain) do
    {x, y} = Movement.step(terrain, p.x, p.y, p.dx, p.dy, p.layer)
    %{p | x: x, y: y}
  end
end
