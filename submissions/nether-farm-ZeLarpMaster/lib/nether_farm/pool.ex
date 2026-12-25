defmodule NetherFarm.Pool do
  @moduledoc """
  The workers of phase 2. A shard no longer sends its own players' datagrams: it cuts its players
  (their slots, one binary) into chunks, puts them in a shared queue (a public ETS table, ordered so
  the chunks of all shards interleave) and waits for the chunks to be done. One worker per scheduler
  takes chunks until the queue is empty, so the 16 shards' uneven loads even out over the 8 schedulers.

  A chunk is one NIF call (`ViewNif.sess_run/6`, `c_src/sess_core.c`): for each slot it runs the
  view, queues the INFO/LEAVE bodies on the native session, picks what is due (resends included),
  packs, and at the end sends the lot with `sendmmsg`. The sessions live in native memory, so
  nothing but the slot list goes to a worker and nothing but counters comes back.

  Datagrams go out on the shard's raw fd, so any process may send them. The shard handles no UDP
  while it waits (the messages queue up). A chunk that is not back after `@wait` is given up on: if
  it is still running, its viewers are skipped by the next tick's chunk (their session lock is
  taken) and surveyed again after that.
  """

  use GenServer

  alias NetherFarm.ViewNif

  @table :nf_p2_jobs
  # NF_POOLTAB=0 gives back the old way (below)
  @tabs :nf_p2_tables
  # chunks per shard and tick
  @chunks 12
  @wait 1_500
  # bytes of datagram scratch per worker (a chunk is ~100 viewers of ~4 datagrams; it grows if needed)
  @arena 4 * 1024 * 1024

  def start_link(opts), do: GenServer.start_link(__MODULE__, opts, name: __MODULE__)

  @impl true
  def init(_opts) do
    :ets.new(@table, [:named_table, :public, :ordered_set, write_concurrency: true])
    :ets.new(@tabs, [:named_table, :public, :set, read_concurrency: true])
    :persistent_term.put({__MODULE__, :shared}, System.get_env("NF_POOLTAB") != "0")
    n = worker_count()
    IO.puts(:stderr, "pool: #{n} phase 2 workers (#{System.schedulers_online()} schedulers online)")
    workers = for i <- 1..n, do: spawn_link(fn -> worker(i) end)
    :persistent_term.put({__MODULE__, :workers}, workers)
    {:ok, %{}}
  end

  @doc """
  The number of workers: one per scheduler, or env `NF_WORKERS` (1..64, read at boot; anything else
  falls back to the schedulers, with a stderr line).
  """
  def worker_count(env \\ System.get_env("NF_WORKERS")) do
    case env do
      nil ->
        System.schedulers_online()

      "" ->
        System.schedulers_online()

      v ->
        case Integer.parse(v) do
          {n, ""} when n in 1..64 ->
            n

          _ ->
            IO.puts(:stderr, "pool: NF_WORKERS=#{v} is not in 1..64; using one per scheduler")
            System.schedulers_online()
        end
    end
  end

  @doc """
  Send the views of the players in `live` (their slots, u16 little-endian each), through the workers.
  `ctx` is `%{idx, fd, drops, prof}`. Returns the profile sums `{view, pack, send, dgrams}` (zeros
  unless `ctx.prof`) and the slots whose reliable backlog is over the limit.
  """
  def run(<<>>, _ctx, _tick, _tables), do: {{0, 0, 0, 0}, []}

  def run(live, ctx, tick, tables) do
    n = div(byte_size(live), 2)
    size = 2 * max(div(n + @chunks - 1, @chunks), 1)
    ref = make_ref()
    me = self()

    chunks =
      for {off, i} <- Enum.with_index(0..(byte_size(live) - 1)//size),
          do: {i, binary_part(live, off, min(size, byte_size(live) - off))}

    # The tick's tables (16 pairs of binaries, the same for every shard and chunk) go into the table once, and a
    # worker copies them once per tick: copying them into and out of every chunk's row was ~190 x 2 x 32 reference
    # counts on a few shared cache lines per tick. NF_POOLTAB=0 puts them in every row again.
    row_tables =
      if :persistent_term.get({__MODULE__, :shared}, true) do
        publish(tick, tables)
        :shared
      else
        tables
      end

    for {i, chunk} <- chunks do
      :ets.insert(@table, {{i, ctx.idx}, me, ref, ctx, tick, row_tables, chunk})
    end

    for w <- :persistent_term.get({__MODULE__, :workers}), do: send(w, :wake)
    collect(ref, length(chunks), {0, 0, 0, 0}, [], ctx)
  end

  @doc "Drops the stored tables: a coordinator that starts again counts its ticks from 0, and must not find old ones."
  def forget_tables do
    if :ets.whereis(@tabs) != :undefined, do: :ets.delete_all_objects(@tabs)
    :ok
  end

  # the first shard of a tick to get here stores the tables; rows of ticks before the previous one go. A second shard
  # racing the first stores the same tables again, which is harmless.
  defp publish(tick, tables) do
    if not :ets.member(@tabs, tick) do
      :ets.insert(@tabs, {tick, tables})
      :ets.select_delete(@tabs, [{{:"$1", :_}, [{:<, :"$1", tick - 1}], [true]}])
    end
  end

  # the tables of `tick` for this worker: copied from the table on the first chunk of a tick, then kept
  defp tick_tables(tick) do
    case Process.get(:nf_tabs) do
      {^tick, tables} ->
        tables

      _ ->
        case :ets.lookup(@tabs, tick) do
          [{_, tables}] ->
            Process.put(:nf_tabs, {tick, tables})
            tables

          [] ->
            nil
        end
    end
  end

  # `left` is the number of chunks still out
  defp collect(_ref, 0, prof, dead, _ctx), do: {prof, dead}

  defp collect(ref, left, {v, p, s, d}, dead, ctx) do
    receive do
      {^ref, {v2, p2, s2, d2}, dead2} ->
        collect(ref, left - 1, {v + v2, p + p2, s + s2, d + d2}, dead2 ++ dead, ctx)
    after
      @wait ->
        # drop this tick's chunks still queued, so no worker sends their stale views later (a chunk
        # already taken may still run: its results arrive as unknown messages, which the shard ignores)
        :ets.match_delete(@table, {{:_, ctx.idx}, :_, ref, :_, :_, :_, :_})
        IO.puts(:stderr, "shard #{ctx.idx}: #{left} phase 2 chunk(s) missing")
        {{v, p, s, d}, dead}
    end
  end

  # ------------------------------------------------------------------ the workers

  defp worker(widx) do
    Process.put(:widx, widx)
    Process.flag(:min_heap_size, 100_000)
    # the send scratch of this worker (datagram arena, mmsghdr, iovec, cmsg), allocated once
    loop(ViewNif.sess_batch_new(@arena))
  end

  defp loop(batch) do
    receive do
      :wake -> drain(batch)
    end

    loop(batch)
  end

  defp drain(batch) do
    case :ets.first(@table) do
      :"$end_of_table" ->
        :ok

      key ->
        case :ets.take(@table, key) do
          [{_, owner, ref, ctx, tick, tables, chunk}] ->
            tables = if tables == :shared, do: tick_tables(tick), else: tables

            # (no tables: the row of a tick long gone, a straggler; its viewers are surveyed again)
            {prof, dead} =
              if tables == nil, do: {{0, 0, 0, 0}, []}, else: do_chunk(batch, chunk, ctx, tick, tables, key)

            send(owner, {ref, prof, dead})

          # another worker got it first
          [] ->
            :ok
        end

        drain(batch)
    end
  end

  defp do_chunk(batch, chunk, ctx, tick, tables, key) do
    tl? = ctx.prof and NetherFarm.TickLog.on?()
    if tl?, do: tl_start()
    {n, dropped, errno, calls, msgs, view_us, pack_us, send_us, errors, skipped, dead} =
      ViewNif.sess_run(batch, ctx.fd, tables, tick, chunk, if(ctx.prof, do: 1, else: 0))

    if tl? do
      {i, _} = key
      tl_end(tick, ctx.idx, i, n, view_us, pack_us, send_us, calls, ViewNif.sess_maxcall(batch))
    end

    if ctx.drops do
      if dropped > 0, do: :counters.add(ctx.drops, 1, dropped)
      :counters.add(ctx.drops, 3, n)
      :counters.add(ctx.drops, 4, calls)
      :counters.add(ctx.drops, 5, msgs)
      if errors > 0, do: :counters.add(ctx.drops, 6, errors)
      if skipped > 0, do: :counters.add(ctx.drops, 7, skipped)
    end

    if errno != 0, do: send_error(ctx, errno)
    {{view_us, pack_us, send_us, n}, dead}
  rescue
    e ->
      IO.puts(:stderr, "shard #{ctx.idx}: phase 2 chunk failed: #{Exception.message(e)}")
      {{0, 0, 0, 0}, []}
  end

  defp mgc do
    {:garbage_collection, gc} = :erlang.process_info(self(), :garbage_collection)
    Keyword.fetch!(gc, :minor_gcs)
  end

  defp tl_start do
    Process.put(:tl_t0, System.monotonic_time(:microsecond))
    Process.put(:tl_s0, :erlang.system_info(:scheduler_id))
    Process.put(:tl_g0, mgc())
  end

  defp tl_end(tick, shard, i, n, v, p, s, calls, {mc, mcdg, mccpu}) do
    t1 = System.monotonic_time(:microsecond)
    t0 = Process.get(:tl_t0)
    sched1 = :erlang.system_info(:scheduler_id)
    gcs = mgc() - Process.get(:tl_g0)
    row = {tick, Process.get(:widx), shard, i, t0, t1 - t0, Process.get(:tl_s0), sched1, gcs, n, v, p, s, calls, mc, mcdg, mccpu}
    buf = [row | Process.get(:tl_buf, [])]
    first = Process.get(:tl_first, tick)

    # sent in batches: 300 rows, or the rows of 5 ticks, whichever comes first
    if length(buf) >= 300 or tick - first >= 5 do
      NetherFarm.TickLog.rows(:chunks, Enum.reverse(buf))
      Process.put(:tl_buf, [])
      Process.delete(:tl_first)
    else
      Process.put(:tl_buf, buf)
      Process.put(:tl_first, first)
    end
  end

  # a send that failed for a reason other than a full buffer (EPERM, ENETUNREACH, EMSGSIZE...):
  # count it, and say so at most once a second per worker, with the last errno
  defp send_error(ctx, errno) do
    if ctx.drops, do: :counters.add(ctx.drops, 2, 1)
    now = System.monotonic_time(:millisecond)

    if now - Process.get(:nf_errlog, now - 1000) >= 1000 do
      Process.put(:nf_errlog, now)

      IO.puts(
        :stderr,
        "shard #{ctx.idx}: send error (errno #{errno}), see `send errors` in the status line"
      )
    end
  end
end
