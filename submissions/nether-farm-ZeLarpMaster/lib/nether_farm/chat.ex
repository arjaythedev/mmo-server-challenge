defmodule NetherFarm.Chat do
  @moduledoc """
  Nearby chat (DESIGN.md, "Extension messages": `CHAT` 0xA8 in, 0xA7 out). A player's words go to everyone in
  the speaker's view set (150 units in, 155 out) and to the speaker.

  Nothing here runs per tick or per swing. `say/3` runs in the speaker's shard, in phase 1, only when a
  `CHAT` arrives: it checks the rate (1 per 40 ticks, `REJECT 43`), cleans the text, drops a repeat, reads the
  speaker's view set and casts the ids to this process. The process groups them by shard with the table
  `:nf_where` (`{id, shard_pid, slot}`, one insert per join, from `Farm.Play.join/1`) and sends each shard
  `{:farm_out, [{slot, id, frame}]}`, which the shards already handle (reliable, sent at the next tick).

  Above `@budget` frames in one tick, a chat goes only to the speaker and the first `@over` ids of the set.
  `:nf_chat_last` holds `{id, tick, text}` for people who have spoken only. Both tables are swept every 30 s
  of ids that left.
  """

  use GenServer

  alias NetherFarm.{Player, ViewNif, Wire}

  @where :nf_where
  @last :nf_chat_last
  @rate_ticks 40
  @budget 1500
  @over 100
  @sweep_ms 30_000

  def start_link(_), do: GenServer.start_link(__MODULE__, nil, name: __MODULE__)

  @impl true
  def init(_) do
    :ets.new(@where, [:set, :public, :named_table, read_concurrency: true, write_concurrency: true])
    :ets.new(@last, [:set, :public, :named_table, write_concurrency: true])
    Process.send_after(self(), :sweep, @sweep_ms)
    {:ok, {0, 0}}
  end

  @doc "Remember where a joining player is served (called in its shard, so `self()` is the shard)."
  def where(%Player{id: id, slot: slot}) do
    if :ets.whereis(@where) != :undefined, do: :ets.insert(@where, {id, self(), slot})
    :ok
  end

  @doc """
  The speaker's `CHAT` at `tick`. Returns the reliable frames to answer with: `[]`, or a `REJECT(0xA8, 43)`
  when it came too soon. Bad text (not UTF-8, blank after cleaning) and a repeat are dropped without a word.
  """
  def say(%Player{id: id, slot: slot}, text, tick) do
    cond do
      :ets.whereis(@last) == :undefined ->
        []

      too_soon?(id, tick) ->
        [Wire.reject(0xA8, 43)]

      true ->
        case clean(text) do
          "" ->
            []

          t ->
            if repeat?(id, t) do
              []
            else
              :ets.insert(@last, {id, tick, t})
              ids = [id | List.delete(ViewNif.view_set(slot), id)]
              GenServer.cast(__MODULE__, {:say, Wire.chat(id, t), ids})
              []
            end
        end
    end
  end

  defp too_soon?(id, tick) do
    case :ets.lookup(@last, id) do
      [{_, last, _}] -> tick - last < @rate_ticks
      [] -> false
    end
  end

  defp repeat?(id, t), do: match?([{_, _, ^t}], :ets.lookup(@last, id))

  @doc "Valid UTF-8 only; control, format (bidi, zero-width) and separator characters out, spaces collapsed. `\"\"` when nothing is left."
  def clean(text) when is_binary(text) do
    if String.valid?(text) do
      text
      |> String.replace(~r/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, " ")
      |> String.replace(~r/\s+/u, " ")
      |> String.trim()
    else
      ""
    end
  end

  @impl true
  def handle_cast({:say, frame, ids}, {tick, used}) do
    now = NetherFarm.Farm.Clock.now()
    used = if now == tick, do: used, else: 0
    ids = if used + length(ids) > @budget, do: Enum.take(ids, @over + 1), else: ids

    by_shard =
      Enum.group_by(
        for(id <- ids, [{_, pid, slot}] <- [:ets.lookup(@where, id)], do: {pid, slot, id}),
        &elem(&1, 0),
        fn {_, slot, id} -> {slot, id, frame} end
      )

    for {pid, items} <- by_shard, do: send(pid, {:farm_out, items})
    {:noreply, {now, used + length(ids)}}
  end

  @impl true
  def handle_info(:sweep, st) do
    gone = fn id -> not :ets.member(:nf_names, id) end
    for tab <- [@where, @last], id <- :ets.select(tab, [{{:"$1", :_, :_}, [], [:"$1"]}]), gone.(id), do: :ets.delete(tab, id)
    Process.send_after(self(), :sweep, @sweep_ms)
    {:noreply, st}
  end

  def handle_info(_, st), do: {:noreply, st}
end
