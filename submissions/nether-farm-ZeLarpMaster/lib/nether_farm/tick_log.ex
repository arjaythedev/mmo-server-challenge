defmodule NetherFarm.TickLog do
  @moduledoc """
  A per-tick log for finding out why the worst ticks are slow. Off by default, and free when on
  (the producers only `send` lists of tuples to one writer process, which does all the work).

    * `NF_TICKSUM=1`: one `TS ...` line per tick on stderr (so it lands in the server log): about 130 bytes,
      so a 300 s hold is ~0.8 MB. The columns are listed by `columns/0` and printed in a `TS columns` line at
      boot; a script can read them back. Lines are written about 1.5 s late (the chunk rows of a tick
      come in batches), so the last second of a run is missing.
    * `NF_TICKDIR=dir`: the raw rows as tab-separated files, for the full analysis (~140 MB per hold):
      ticks.tsv (one row per tick, with per-shard lists), chunks.tsv (one row per phase-2 chunk, ~3,800 a
      second) and sched.tsv (context switches per scheduler thread every 10 ms).

  Either one turns the timing on (the NIF's view / pack / send clocks, the shards' phase records), like
  `NF_PROF=1` does, but prints none of the PROF lines.
  """

  # the summary's columns, all integers (microseconds unless noted); every sum is over the tick's phase 2 chunks
  @columns ~w(tick lag pre p1 build p2 dgrams view pack send calls chunks slow slowx
              wdur wdg wsend barrier lcs lastend c0dur c0dg p2lag p1max gcs rq rqmax mcall mcdg mccpu)

  # a chunk is slow when its send time exceeds the tick's mean send time per datagram by this much
  @slow_us 1000
  # a tick is written once a tick row at least this many ticks newer has come in
  @hold_back 10

  @doc """
  The columns of a `TS` line, after the tick number: lag = start lag of the tick; pre, p1, build, p2 = the
  coordinator's phases (the tick is their sum); dgrams, view, pack, send, calls = datagrams, NIF time
  (summed over the chunks, divide by the workers for wall time) and sendmmsg calls; chunks; slow = chunks
  whose send time is `@slow_us` above the tick's mean send time per datagram and slowx = that excess, summed;
  wdur wdg wsend = the longest chunk: its duration, datagrams and send time; barrier = p2 minus the chunks'
  total duration over the number of workers (the pool's idle tail); lcs = from the start of the last chunk of
  the queue (highest index, then shard: the last one a worker takes) to the end of p2; lastend = 1 when that
  chunk also ended last; c0dur c0dg = the cost of the shards'
  chunk 0 (the one the workers wake up on) and its datagrams; p2lag = the largest start lag of a shard in
  phase 2; p1max = the longest shard in phase 1; gcs = minor GCs on the whole VM since the last tick;
  rq rqmax = the schedulers' run queues, summed and the longest; mcall mcdg mccpu = the longest single
  `sendmmsg` call of the tick: its wall time, its datagrams and the thread's CPU time inside it (a call that
  waited off the CPU shows a wall time far above its CPU time).
  """
  def columns, do: @columns

  def requested?, do: System.get_env("NF_TICKSUM") == "1" or System.get_env("NF_TICKDIR") != nil

  @doc "Start the writer if NF_TICKSUM or NF_TICKDIR asks for it."
  def start do
    if requested?() do
      pid =
        spawn(fn -> init(System.get_env("NF_TICKDIR"), System.get_env("NF_TICKSUM") == "1") end)

      :persistent_term.put({__MODULE__, :pid}, pid)
    end
  end

  def on?, do: :persistent_term.get({__MODULE__, :pid}, nil) != nil

  def rows(kind, list) do
    case :persistent_term.get({__MODULE__, :pid}, nil) do
      nil -> :ok
      pid -> send(pid, {:rows, kind, list})
    end
  end

  # ------------------------------------------------------------------ the writer

  defp init(dir, sum?) do
    files = if dir, do: open_files(dir), else: %{}
    if dir, do: :timer.send_interval(10, :sample)
    if sum?, do: IO.puts(:stderr, "TS columns: " <> Enum.join(@columns, " "))

    loop(%{
      files: files,
      threads: scheduler_threads(dir),
      sum?: sum?,
      ticks: %{},
      chunks: %{},
      next: nil,
      gcn: nil
    })
  end

  defp open_files(dir) do
    File.mkdir_p!(dir)

    for k <- [:ticks, :chunks, :sched], into: %{} do
      {:ok, f} =
        :file.open(Path.join(dir, "#{k}.tsv"), [
          :write,
          :raw,
          :binary,
          {:delayed_write, 1_000_000, 2000}
        ])

      {k, f}
    end
  end

  defp scheduler_threads(nil), do: []

  defp scheduler_threads(dir) do
    threads =
      for t <- File.ls!("/proc/self/task"),
          {:ok, comm} <- [File.read("/proc/self/task/#{t}/comm")],
          comm = String.trim(comm),
          String.starts_with?(comm, "erts_sched_"),
          do: {comm, t}

    threads =
      Enum.sort_by(threads, fn {c, _} ->
        c |> String.split("_") |> List.last() |> String.to_integer()
      end)

    IO.puts(:stderr, "ticklog: #{length(threads)} scheduler threads, dir #{dir}")
    threads
  end

  defp loop(st) do
    receive do
      {:rows, kind, list} ->
        if st.files != %{}, do: :file.write(st.files[kind], for(r <- list, do: [fmt(r), ?\n]))
        loop(if st.sum?, do: summarize(st, kind, list), else: st)

      :sample ->
        t = System.monotonic_time(:microsecond)

        sw =
          for {_, tid} <- st.threads do
            s = File.read!("/proc/self/task/#{tid}/status")
            {vol(s, "voluntary_ctxt_switches:"), vol(s, "nonvoluntary_ctxt_switches:")}
          end

        :file.write(st.files.sched, [
          fmt({t, Enum.map(sw, &elem(&1, 0)), Enum.map(sw, &elem(&1, 1))}),
          ?\n
        ])

        loop(st)
    end
  end

  defp vol(s, key) do
    [_, rest] = String.split(s, "\n" <> key, parts: 2)
    rest |> String.trim_leading() |> Integer.parse() |> elem(0)
  end

  # ------------------------------------------------------------------ the summary

  # (rows of a tick that was already written come from a worker that sat idle with a part-full batch: dropped)
  defp summarize(st, :chunks, list) do
    fresh = if st.next, do: Enum.filter(list, &(elem(&1, 0) >= st.next)), else: list

    %{
      st
      | chunks:
          Enum.reduce(fresh, st.chunks, fn r, acc ->
            Map.update(acc, elem(r, 0), [r], &[r | &1])
          end)
    }
  end

  defp summarize(st, :ticks, list) do
    ticks = Enum.reduce(list, st.ticks, fn r, acc -> Map.put(acc, elem(r, 0), r) end)
    newest = list |> List.last() |> elem(0)

    emit(
      %{st | ticks: ticks, next: st.next || ticks |> Map.keys() |> Enum.min()},
      newest - @hold_back
    )
  end

  # write the lines of the ticks up to `upto`, in order
  defp emit(%{next: next} = st, upto) when next > upto, do: st

  defp emit(st, upto) do
    {row, ticks} = Map.pop(st.ticks, st.next)
    {chunks, rest} = Map.pop(st.chunks, st.next, [])
    st = %{st | ticks: ticks, chunks: rest, next: st.next + 1}

    if row do
      {line, gcn} = line(row, chunks, st.gcn)
      IO.puts(:stderr, line)
      emit(%{st | gcn: gcn}, upto)
    else
      emit(st, upto)
    end
  end

  # the TS line of one tick, from its row (see Prof.tick_row/7) and its chunk rows (see Pool.tl_end/8)
  defp line(
         {tick, t0, lag, pre, p1, build, p2, gcn, _gcw, rq, rqmax, f1d, _f1l, _f2d, f2l, _, _, _,
          _, _},
         chunks,
         gcn0
       ) do
    workers = max(length(:persistent_term.get({NetherFarm.Pool, :workers}, [])), 1)
    ts2 = t0 + pre + p1 + build

    # a chunk: {tick, worker, shard, index, start, duration, sched0, sched1, gcs, dgrams, view, pack, send, calls, mcall, mcdg, mccpu}
    dur = fn c -> elem(c, 5) end
    dgs = Enum.sum(for c <- chunks, do: elem(c, 9))
    sum = fn i -> Enum.sum(for c <- chunks, do: elem(c, i)) end
    send_rate = sum.(12) / max(dgs, 1)
    excess = for c <- chunks, e = elem(c, 12) - send_rate * elem(c, 9), e > @slow_us, do: e
    work = Enum.sum(for c <- chunks, do: dur.(c))
    worst = Enum.max_by(chunks, dur, fn -> {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0} end)
    mcall = Enum.max_by(chunks, &elem(&1, 14), fn -> {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0} end)

    # the last chunk of the queue (workers take the lowest {index, shard} first)
    last =
      Enum.max_by(chunks, &{elem(&1, 3), elem(&1, 2)}, fn ->
        {0, 0, 0, 0, ts2, 0, 0, 0, 0, 0, 0, 0, 0, 0}
      end)

    last_end = Enum.max(for(c <- chunks, do: elem(c, 4) + dur.(c)), fn -> 0 end)
    chunk0 = for c <- chunks, elem(c, 3) == 0, do: c

    cols = [
      tick,
      lag,
      pre,
      p1,
      build,
      p2,
      dgs,
      sum.(10),
      sum.(11),
      sum.(12),
      sum.(13),
      length(chunks),
      length(excess),
      round(Enum.sum(excess)),
      dur.(worst),
      elem(worst, 9),
      elem(worst, 12),
      p2 - div(work, workers),
      ts2 + p2 - elem(last, 4),
      if(elem(last, 4) + dur.(last) >= last_end, do: 1, else: 0),
      Enum.sum(for(c <- chunk0, do: dur.(c))),
      Enum.sum(for(c <- chunk0, do: elem(c, 9))),
      Enum.max(f2l, fn -> 0 end),
      Enum.max(f1d, fn -> 0 end),
      gcn - (gcn0 || gcn),
      rq,
      rqmax,
      elem(mcall, 14),
      elem(mcall, 15),
      elem(mcall, 16)
    ]

    {["TS " | Enum.intersperse(Enum.map(cols, &Integer.to_string/1), " ")], gcn}
  end

  # ------------------------------------------------------------------ the raw files

  defp fmt(t) when is_tuple(t),
    do: t |> Tuple.to_list() |> Enum.map(&fmt/1) |> Enum.intersperse(?\t)

  defp fmt(l) when is_list(l), do: l |> Enum.map(&fmt/1) |> Enum.intersperse(?,)
  defp fmt(i) when is_integer(i), do: Integer.to_string(i)
  defp fmt(f) when is_float(f), do: :erlang.float_to_binary(f, decimals: 3)
end
