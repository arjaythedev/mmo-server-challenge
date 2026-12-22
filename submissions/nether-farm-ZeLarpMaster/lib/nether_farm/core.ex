defmodule NetherFarm.Core do
  @moduledoc """
  The numbers of the core contract (docs/CORE.md, data/core.json), hardcoded so this folder is
  self-contained, plus the f32 rounding the movement rule needs.
  """

  @world 10_000.0
  @tick_ms 50
  @step 5.0
  @aoi 150.0
  @aoi_keep 155.0
  @near 50.0
  @far_every 4
  @hotspot_every 1200
  @hotspot_radius 200.0
  @use_cooldown 20

  # {weight, reward} per outcome; the outcome index is the position in the list
  @use_table [{600, 1}, {250, 5}, {100, 25}, {40, 100}, {9, 1000}, {1, 10_000}]
  @use_total_weight 1000

  def world, do: @world
  def tick_ms, do: @tick_ms
  def step, do: @step
  def aoi, do: @aoi
  def aoi_keep, do: @aoi_keep
  def near, do: @near
  def far_every, do: @far_every
  def hotspot_every, do: @hotspot_every
  def hotspot_radius, do: @hotspot_radius
  def use_cooldown, do: @use_cooldown
  def use_table, do: @use_table

  @doc "Round a float to the nearest f32 (the value stays an Elixir float). Raises MatchError past f32 range."
  def f32(x) do
    <<v::float-32>> = <<x::float-32>>
    v
  end

  @doc "Outcome `{index, reward}` for a uniform integer draw `r` in `0..999`."
  def roll(r) when r >= 0 and r < @use_total_weight, do: roll(@use_table, r, 0)

  defp roll([{weight, reward} | _], r, i) when r < weight, do: {i, reward}
  defp roll([{weight, _} | rest], r, i), do: roll(rest, r - weight, i + 1)

  @doc "A random USE outcome `{index, reward}`."
  def roll_random, do: roll(:rand.uniform(@use_total_weight) - 1)
end
