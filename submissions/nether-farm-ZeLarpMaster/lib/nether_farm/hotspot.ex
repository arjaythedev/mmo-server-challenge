defmodule NetherFarm.Hotspot do
  @moduledoc """
  The seeded hotspot path (docs/CORE.md -> The hotspot path), all f64 math on a splitmix64 stream.
  Period `k` covers ticks `[1200k, 1200(k+1))`. Period 0 is a random point; every later period
  jumps exactly 3,000 units in a random direction and reflects off the box `[500, 9500]`.
  """

  import Bitwise
  alias NetherFarm.Terrain

  @mask 0xFFFFFFFFFFFFFFFF
  @lo 500.0
  @hi 9500.0
  @jump 3000.0
  @tries 1000

  defstruct [:rng, :terrain, k: 0, x: 0.0, y: 0.0]

  @doc """
  Period 0 for `seed`. On a terrain where a draw can miss, it is drawn again (up to 1000 tries), and
  if all 1000 miss, the last draw snaps to the nearest cell that allows a hotspot layer
  (`HotspotPath::new` in crates/common).
  """
  def new(seed, terrain \\ Terrain.open()) do
    draw_start(%__MODULE__{rng: seed &&& @mask, terrain: terrain}, @tries)
  end

  defp draw_start(h, tries) do
    {u, rng} = draw(h.rng)
    {v, rng} = draw(rng)
    x = 500.0 + 9000.0 * u
    y = 500.0 + 9000.0 * v
    h = %{h | rng: rng, x: x, y: y}

    cond do
      Terrain.hotspot_ok?(h.terrain, x, y) -> h
      tries <= 1 -> snap(h)
      true -> draw_start(h, tries - 1)
    end
  end

  @doc "The next period: a jump of exactly 3,000 units."
  def advance(%__MODULE__{} = h) do
    advance_try(%{h | k: h.k + 1}, h.x, h.y, @tries)
  end

  defp advance_try(h, x0, y0, tries) do
    {u, rng} = draw(h.rng)
    a = :math.pi() * 2 * u
    x = reflect(x0 + :math.cos(a) * @jump)
    y = reflect(y0 + :math.sin(a) * @jump)
    h = %{h | rng: rng, x: x, y: y}

    cond do
      Terrain.hotspot_ok?(h.terrain, x, y) -> h
      tries <= 1 -> snap(h)
      true -> advance_try(h, x0, y0, tries - 1)
    end
  end

  # every try missed: the nearest cell that allows a hotspot layer
  defp snap(h) do
    {x, y} = Terrain.snap_hotspot(h.terrain, h.x, h.y)
    %{h | x: x, y: y}
  end

  @doc "Advance until period `k`."
  def seek(%__MODULE__{k: k} = h, k), do: h
  def seek(%__MODULE__{k: have} = h, k) when have < k, do: seek(advance(h), k)

  # fold a coordinate back into [500, 9500]
  defp reflect(v) do
    span = @hi - @lo
    m = 2.0 * span
    r = :math.fmod(v - @lo, m)
    t = if r < 0.0, do: r + m, else: r
    t = if t > span, do: m - t, else: t
    @lo + t
  end

  # splitmix64: a uniform float in [0, 1) with 53 bits, and the next state
  defp draw(state) do
    {n, state} = next(state)
    {(n >>> 11) / 9_007_199_254_740_992.0, state}
  end

  defp next(state) do
    state = state + 0x9E3779B97F4A7C15 &&& @mask
    z = state
    z = bxor(z, z >>> 30) * 0xBF58476D1CE4E5B9 &&& @mask
    z = bxor(z, z >>> 27) * 0x94D049BB133111EB &&& @mask
    {bxor(z, z >>> 31), state}
  end
end
