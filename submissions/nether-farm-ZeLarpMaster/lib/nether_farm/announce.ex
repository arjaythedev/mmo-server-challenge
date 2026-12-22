defmodule NetherFarm.Announce do
  @moduledoc """
  News of a rare find (DESIGN.md, "Extension messages": `ANNOUNCE` 0xA9, out only). When a player who farms finds
  the Silver Key, every other connected player is told once: who, what and where.

  The shard of the finder (phase 1, on a swing that came out as a key, 1 in 1,000) casts `found/5` and goes on; the
  tick never waits. This process keeps the cooldown (one announcement per `cooldown_ms`, 5 s, server-wide; a find
  inside it is dropped, not queued), reads every row of `:nf_where` (the table `Chat` keeps: `{id, shard_pid, slot}`),
  and sends each shard the frame as `{:farm_out, ...}`, which the shards already handle (reliable, sent at the next
  tick). Nothing here runs per tick or per swing, and bots never farm, so a load test never reaches it.
  """

  use GenServer

  alias NetherFarm.Wire

  @where :nf_where
  @cooldown_ms 5_000

  def start_link(opts \\ []), do: GenServer.start_link(__MODULE__, opts, name: __MODULE__)

  @doc "`id`, named `name`, found `item` at `x, y`. Returns at once."
  def found(id, name, item, x, y), do: GenServer.cast(__MODULE__, {:found, id, name, item, x, y})

  @impl true
  def init(opts), do: {:ok, %{cooldown: Keyword.get(opts, :cooldown_ms, @cooldown_ms), last: nil}}

  @impl true
  def handle_cast({:found, id, name, item, x, y}, %{cooldown: cd, last: last} = st) do
    now = System.monotonic_time(:millisecond)

    if last == nil or now - last >= cd do
      send_all(Wire.announce(id, item, x, y, name || ""), id)
      {:noreply, %{st | last: now}}
    else
      {:noreply, st}
    end
  end

  defp send_all(frame, finder) do
    if :ets.whereis(@where) != :undefined do
      rows = :ets.select(@where, [{{:"$1", :"$2", :"$3"}, [{:"=/=", :"$1", finder}], [{{:"$2", :"$3", :"$1"}}]}])
      by_shard = Enum.group_by(rows, &elem(&1, 0), fn {_, slot, id} -> {slot, id, frame} end)
      for {pid, items} <- by_shard, do: send(pid, {:farm_out, items})
    end
  end
end
