defmodule NetherFarm.Movement do
  @moduledoc """
  Core movement, exact in f32 (docs/CORE.md -> The movement rule; core::step_terrain in Rust).
  Elixir floats are f64, so every operation is rounded to f32 the way the f32 original rounds it.
  """

  alias NetherFarm.{Core, Terrain}
  import NetherFarm.Core, only: [f32: 1]

  @doc """
  Normalize a MOVE direction in f32: `len = sqrt(dx*dx + dy*dy)`, then `dx/len, dy/len`.
  `len <= 1e-6` or a non-finite value means stop, `{0.0, 0.0}`.
  """
  def unit_dir(dx, dy) do
    len = f32(:math.sqrt(f32(f32(dx * dx) + f32(dy * dy))))

    if len > 1.0e-6 do
      {f32(dx / len), f32(dy / len)}
    else
      {0.0, 0.0}
    end
  rescue
    # an f32 overflow (the original gets infinity): not finite means stop
    MatchError -> {0.0, 0.0}
  end

  @doc "One tick from `(x, y)` in unit direction `(dx, dy)`, clamped to the world. Terrain ignored."
  def step_pos(x, y, dx, dy), do: {along(x, dx), along(y, dy)}

  @doc """
  One tick with terrain, for a player on `layer`: the usual step if its cell allows the layer;
  else slide along x only, else along y only, else stay put.
  """
  def step(terrain, x, y, dx, dy, layer) do
    {tx, ty} = step_pos(x, y, dx, dy)

    cond do
      Terrain.allowed?(terrain, tx, ty, layer) -> {tx, ty}
      dx != 0.0 and Terrain.allowed?(terrain, along(x, dx), y, layer) -> {along(x, dx), y}
      dy != 0.0 and Terrain.allowed?(terrain, x, along(y, dy), layer) -> {x, along(y, dy)}
      true -> {x, y}
    end
  end

  # x + dx * 5 in f32 (the product is rounded before the sum), clamped to the world
  defp along(v, d) do
    f32(v + f32(d * Core.step())) |> max(0.0) |> min(Core.world())
  end
end
