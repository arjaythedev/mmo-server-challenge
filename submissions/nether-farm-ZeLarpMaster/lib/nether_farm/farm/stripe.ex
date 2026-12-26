defmodule NetherFarm.Farm.Stripe do
  @moduledoc """
  One owner of tiles: the chunks whose key hashes to this stripe (`stripe_of/1`). A stripe is a
  process, so every change to a tile is serialized: two shards asking for the same tile in the same
  tick are answered in the order their requests arrive, the first one gets it and the second one
  gets a REJECT. It is the only writer of its chunks and of their viewer lists.

  Shards and stripes never wait for each other. A shard `send`s a request (an action, a batch of
  chunk enters and drops, a leaving session) and carries on; a stripe `send`s its answers and
  frames to the shards, which hand them to the sessions at the start of their next phase 1, like
  any frame the shard queues. Nothing in the tick's barriers waits on a stripe, so a slow stripe
  delays crops, never a tick. Messages from one stripe to one shard arrive in the order they were
  sent, so a viewer's snapshot comes before the changes after it, and a CHUNK_DROP after them.

  The stripe wakes itself for the earliest due entry of its tiles (growth, rot, the Blessing's landing), and flushes the
  tile changes of a tick once (`:flush` is queued behind the messages already waiting).
  """

  use GenServer

  alias NetherFarm.{Hotspot, Terrain}
  alias NetherFarm.Farm.{Balance, Chunks, Clock}

  @max_wait_ms 30_000

  def name(i), do: :"nf_farm_#{i}"
  def count, do: :persistent_term.get({__MODULE__, :count}, 8)
  def stripe_of({cx, cy}), do: :erlang.phash2({cx, cy}, count())
  def set_count(n), do: :persistent_term.put({__MODULE__, :count}, n)

  def start_link(opts) do
    idx = Keyword.fetch!(opts, :idx)
    GenServer.start_link(__MODULE__, opts, name: name(idx))
  end

  @impl true
  def init(opts) do
    # with a `:seed` the stripe replays the Blessing's path (crops it lands on); without, no landings
    path = if seed = opts[:seed], do: Hotspot.new(seed, Keyword.get(opts, :terrain, Terrain.open()))
    {:ok, %{idx: Keyword.fetch!(opts, :idx), chunks: Chunks.new(path), flush: false, timer: nil, timer_at: nil}}
  end

  # ------------------------------------------------------------------ requests (all `send`s, no replies)

  @impl true
  def handle_info({:farm_act, {pid, slot, id} = from, tick, {:grace, tiles, budget, ripened}}, st) do
    {chunks, out, rest, budget, ripened} = Chunks.grace(st.chunks, tick, from, tiles, budget, st.idx, ripened)

    case rest do
      [{x, y} | _] when budget > 0 ->
        send(name(stripe_of(Chunks.chunk_of(x, y))), {:farm_act, from, tick, {:grace, rest, budget, ripened}})

      _ ->
        send(pid, {:farm_res, slot, id, 0xA3, {:grace_end, budget, ripened}})
    end

    {:noreply, after_change(%{st | chunks: chunks}, out)}
  end

  def handle_info({:farm_act, from, tick, req}, st) do
    {chunks, out} = Chunks.act(st.chunks, tick, from, req)
    {:noreply, after_change(%{st | chunks: chunks}, out)}
  end

  def handle_info({:farm_view, pid, events}, st) do
    {chunks, out} = Chunks.view(st.chunks, Clock.now(), pid, events)
    {:noreply, after_change(%{st | chunks: chunks}, out)}
  end

  def handle_info({:farm_gone, pid, slot, id, held}, st),
    do: {:noreply, after_change(%{st | chunks: Chunks.gone(st.chunks, pid, slot, id, held)}, [])}

  def handle_info(:flush, st) do
    {chunks, out} = Chunks.flush(st.chunks, Clock.now())
    deliver(out)
    {:noreply, %{st | chunks: chunks, flush: false}}
  end

  def handle_info({:due, at}, st) do
    st = %{st | timer: nil, timer_at: nil}
    {chunks, more?} = Chunks.run_due(st.chunks, Clock.now())
    if more?, do: send(self(), {:due, at})
    {:noreply, after_change(%{st | chunks: chunks}, [])}
  end

  def handle_info(_other, st), do: {:noreply, st}

  @impl true
  def handle_call(:state, _from, st), do: {:reply, st.chunks, st}

  # ------------------------------------------------------------------ after every message

  defp after_change(st, out) do
    deliver(out)
    {chunks, freed} = Chunks.take_freed(st.chunks)
    deliver(freed)
    st = %{st | chunks: chunks}
    st = if Chunks.dirty?(chunks) and not st.flush, do: arm_flush(st), else: st
    arm_timer(st)
  end

  defp arm_flush(st) do
    send(self(), :flush)
    %{st | flush: true}
  end

  # one timer, for the earliest entry: a later one is replaced when an earlier entry appears
  defp arm_timer(st) do
    case Chunks.next_due(st.chunks) do
      nil ->
        st

      due when st.timer_at != nil and st.timer_at <= due ->
        st

      due ->
        if st.timer, do: Process.cancel_timer(st.timer)
        ms = min(max((due - Clock.now()) * div(1000, Balance.tps()), 0), @max_wait_ms)
        %{st | timer: Process.send_after(self(), {:due, due}, ms), timer_at: due}
    end
  end

  defp deliver(msgs), do: Enum.each(msgs, fn {pid, msg} -> send(pid, msg) end)
end
