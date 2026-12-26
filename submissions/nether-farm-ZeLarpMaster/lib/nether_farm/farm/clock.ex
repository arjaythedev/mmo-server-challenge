defmodule NetherFarm.Farm.Clock do
  @moduledoc """
  The tick the coordinator last started, for the farm stripes (a crop's stage is a function of this
  time). One atomic, written once a tick. Tests set it by hand: nothing here sleeps.
  """

  @key {__MODULE__, :ref}

  def start do
    :persistent_term.put(@key, :atomics.new(1, signed: false))
    :ok
  end

  def set(tick), do: :atomics.put(:persistent_term.get(@key), 1, tick)
  def now, do: :atomics.get(:persistent_term.get(@key), 1)
end
