defmodule NetherFarm.Config do
  @moduledoc "Settings from the environment: `PORT` (default 7000), `HOTSPOT_SEED` (a u64) and `NF_TERRAIN` (a map file)."

  @shards 16

  def shards, do: @shards

  def port do
    case System.get_env("PORT") do
      nil -> 7000
      "" -> 7000
      v -> String.to_integer(v)
    end
  end

  @doc """
  Path of the terrain map, or nil for the open map: `NF_TERRAIN` (set by run.sh to the entry's
  terrain.txt when that file exists).
  """
  def terrain_path do
    case System.get_env("NF_TERRAIN") do
      nil -> nil
      "" -> nil
      path -> path
    end
  end

  def seed do
    case System.get_env("HOTSPOT_SEED") do
      nil -> 1
      "" -> 1
      v -> String.to_integer(v)
    end
  end
end
