defmodule NetherFarm.Snapshot do
  @moduledoc """
  The tick's shared, read-only view of the world: the players' records by slot, and the grid built
  from them, both native (see `c_src/view_nif.c` for what a viewer is sent and when).

  Each tick:

    1. phase 1: every shard `publish/3`es its players: the 13-byte STATE record, `fresh` flag and
       slot of each go into the native record table (`ViewNif.put_recs/2`).
    2. build: every shard `build/1`s one strip of the grid (the cell rows `cy mod 16 == strip`) with
       one native call: a counting sort of the table into cells of 8x32 units, the records kept in cell
       order. The coordinator collects the 16 `{index, data}` pairs into the `tables` tuple and hands
       it to every shard with the phase 2 message (messages carry large binaries by reference).
    3. phase 2: shards call `view_bodies/7` for each viewer. A viewer's visible set is kept in the
       NIF between ticks; everything about it is in `c_src/view_nif.c`.

  A player is `fresh` for the 4 ticks after it joins (or after any jump of its position, of which
  the game has none: players move 5 units a tick at most), because a viewer that has not surveyed
  since then does not have it in its set yet.
  """

  use GenServer

  # the cell key of a position: kept for the callers that still compute one (the grid does not use it)
  @cell 128.0
  @kw 135
  @names :nf_names
  @dead :nf_dead
  @ids :nf_ids
  @unit 16
  # ticks a player stays `fresh` after it joined
  @fresh_ticks 4

  def start_link(_), do: GenServer.start_link(__MODULE__, nil, name: __MODULE__)

  @impl true
  def init(_) do
    :ets.new(@names, [
      :set,
      :public,
      :named_table,
      read_concurrency: true,
      write_concurrency: true
    ])

    :ets.new(@dead, [:duplicate_bag, :public, :named_table, write_concurrency: true])
    NetherFarm.ViewNif.reset()
    :persistent_term.put(@ids, :atomics.new(1, signed: false))
    {:ok, nil}
  end

  @doc "The next player id: unique across shards, never 0."
  def next_id, do: :atomics.add_get(:persistent_term.get(@ids), 1, 1) |> rem(0xFFFFFFFF) |> max(1)

  @doc "Forget the names of the players that left. Called between ticks."
  def clear do
    for {:gone, id} <- :ets.take(@dead, :gone) do
      :ets.delete(@names, id)
      NetherFarm.ViewNif.drop_name(id)
    end

    :ok
  end

  @doc "A player joined: its INFO frame is what viewers get when it comes into view."
  def put_info(id, frame) do
    NetherFarm.ViewNif.put_name(id, frame)
    :ets.insert(@names, {id, frame})
  end

  # ------------------------------------------------------------------ publish and build

  @doc "The cell key of a position."
  def cell(x, y), do: (floor(y / @cell) + 4) * @kw + floor(x / @cell) + 4

  @doc "Is a player that joined at tick `born` still `fresh` at `tick`?"
  def fresh?(born, tick), do: tick - born < @fresh_ticks

  @doc """
  Publish a shard's players: `[{rec, key, slot, fresh}]` (the 13-byte STATE record, the cell key now
  (unused: the grid is built from the records), the player's slot, 1 while it is `fresh`, else 0).
  `tick` picks the native table the records go to (by parity).
  """
  def publish(_shards, players, tick), do: NetherFarm.ViewNif.put_recs(tick, players)

  @doc "A player is gone (disconnected): its name is dropped at the next `clear/0`, its slot freed now."
  def gone(id, slot) do
    :ets.insert(@dead, {:gone, id})
    NetherFarm.ViewNif.slot_free(slot)
    :ok
  end

  @doc """
  Build strip `strip` of the grid (cell rows `cy mod 16 == strip`) from what every shard published for
  the tick: `{index, data}`. Reads the whole record table, so call it after every shard's `publish/3`.
  """
  def build(strip), do: NetherFarm.ViewNif.build(strip)

  # ------------------------------------------------------------------ a viewer's frames

  @doc """
  What the viewer in `slot` (player `id`, at `(x, y)`) is owed this tick: `{spans, total, bodies}`.
  `spans` are the STATE records as `{count, binary}`, `bodies` the reliable message bodies: `events`
  (frames queued for this viewer, oldest first), then the INFO and LEAVE frames. `tables` is the
  tuple of every shard's `build/1` result. The NIF keeps the viewer's visible set between calls.
  """
  def view_bodies(slot, id, x, y, tick, tables, events) do
    NetherFarm.ViewNif.view(tables, slot, id, trunc(x * @unit), trunc(y * @unit), tick, events)
  end
end
