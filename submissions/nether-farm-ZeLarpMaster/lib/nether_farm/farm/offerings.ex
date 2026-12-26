defmodule NetherFarm.Farm.Offerings do
  @moduledoc """
  What everyone has offered at the church since the server started, in rank points: one atomic that the
  shards add to when a player sells there, plus the crowd's share (`Balance.crowd_points/2`): every
  `Balance.crowd_swings_per_point` swings made inside the Blessing (by anyone) count as one more point, up to
  `Balance.crowd_points_per_minute` a minute on average since the start; the swings are one write-concurrent
  counter that `Farm.Play.after_use/4` bumps. `total/0` is read for `FARM_INFO`, `SOLD` and the end of every `INV`
  (lock-free reads, safe on a tick). Nothing is kept across a restart.
  """

  alias NetherFarm.Farm.Balance

  @key {__MODULE__, :ref}
  @swings_key {__MODULE__, :swings}
  @started_key {__MODULE__, :started}

  def start do
    :persistent_term.put(@key, :atomics.new(1, signed: false))
    :persistent_term.put(@swings_key, :counters.new(1, [:write_concurrency]))
    :persistent_term.put(@started_key, System.monotonic_time(:second))
    :ok
  end

  def add(points), do: :atomics.add_get(:persistent_term.get(@key), 1, points) + swing_points()

  @doc "One swing made inside the Blessing."
  def swing, do: :counters.add(:persistent_term.get(@swings_key), 1, 1)

  def total, do: :atomics.get(:persistent_term.get(@key), 1) + swing_points()

  @doc "The swings made inside the Blessing since the start."
  def swings, do: :counters.get(:persistent_term.get(@swings_key), 1)

  defp swing_points, do: Balance.crowd_points(swings(), System.monotonic_time(:second) - :persistent_term.get(@started_key))
end
