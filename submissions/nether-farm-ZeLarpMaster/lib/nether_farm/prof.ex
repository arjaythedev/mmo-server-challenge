defmodule NetherFarm.Prof do
  @moduledoc """
  Per-tick timing report, only when the server runs with `NF_PROF=1` (the coordinator's process
  dictionary holds the accumulators). Every 100 ticks it prints, per phase, the average start lag
  after the coordinator sent the message, the average, fastest and slowest shard duration, the
  average idle time at the barrier (slowest end minus a shard's end), and for phase 2 the split
  of the shards' time and the receive path between phases.
  """

  @doc "NF_PROF=1: the whole report (the PROF lines, SYSMON at low thresholds, OVERRUN and JUMP lines)."
  def full?, do: System.get_env("NF_PROF") == "1"

  @doc """
  Whether the shards, the pool and the coordinator take timings: the report, or a tick log
  (`NF_TICKSUM=1` or `NF_TICKDIR`, see `NetherFarm.TickLog`), which needs the same timings but prints no PROF line.
  """
  def timing?, do: full?() or NetherFarm.TickLog.requested?()

  @doc """
  Print long GCs and long scheduling of any process as `SYSMON` lines: >= 10 ms / 20 ms under
  `NF_PROF=1`, >= 25 ms / 40 ms otherwise (at most 200 lines, so a bad run can't flood the log).
  """
  def start_monitor(prof?) do
    {gc, sched} = if prof?, do: {10, 20}, else: {25, 40}

    spawn(fn ->
      :erlang.system_monitor(self(), [{:long_gc, gc}, {:long_schedule, sched}])
      monitor_loop(200)
    end)
  end

  defp monitor_loop(0), do: :erlang.system_monitor(:undefined)

  defp monitor_loop(left) do
    receive do
      {:monitor, pid, kind, info} ->
        name =
          case Process.info(pid, :registered_name) do
            {_, n} when n != [] -> n
            _ -> inspect(pid)
          end

        IO.puts(
          :stderr,
          "SYSMON #{System.monotonic_time(:millisecond)} #{kind} #{name} #{inspect(info, limit: 8)}"
        )
    end

    monitor_loop(left - 1)
  end

  def add({:prof, phase, idx, tick, t0, t1, extra}) do
    Process.put({:recs, phase}, [{idx, tick, t0, t1, extra} | Process.get({:recs, phase}, [])])
    true
  end

  def tick(tick, t_start, ts1, tsb, ts2, t_end, start_lag, full?) do
    sends = %{p1: ts1, build: tsb, p2: ts2}

    for phase <- [:p1, :build, :p2] do
      full =
        for {idx, ^tick, t0, t1, ex} <- Process.get({:recs, phase}, []), do: {idx, t0, t1, ex}

      Process.put({:full, phase}, Enum.sort(full))
      Process.put({:recs, phase}, [])
      if full?, do: phase_stats(phase, full, sends[phase])
    end

    if full? do
      acc(:coord, :pre, ts1 - t_start)
      acc(:coord, :total, t_end - t_start)
      acc(:coord, :n, 1)
      tail(tick, t_start, ts1, tsb, ts2, t_end)
    end

    tick_row(tick, t_start, ts1, tsb, ts2, t_end, start_lag)
    if full?, do: maybe_print(tick)
  end

  defp phase_stats(phase, full, ts) do
    recs = for {_, t0, t1, ex} <- full, do: {t0, t1, ex}
    slow = Enum.max_by(full, fn {_, t0, t1, _} -> t1 - t0 end, fn -> {-1, 0, 0, {}} end)
    Process.put({:tail, phase}, slow)
    n = max(length(recs), 1)
    lag = Enum.sum(for {t0, _, _} <- recs, do: t0 - ts) / n
    durs = for {t0, t1, _} <- recs, do: t1 - t0
    ends = for {_, t1, _} <- recs, do: t1
    last = Enum.max(ends, fn -> 0 end)
    idle = Enum.sum(for e <- ends, do: last - e) / n
    acc(phase, :lag, lag)
    acc(phase, :avg, Enum.sum(durs) / n)
    acc(phase, :min, Enum.min(durs, fn -> 0 end))
    acc(phase, :max, Enum.max(durs, fn -> 0 end))
    acc(phase, :idle, idle)
    acc(phase, :wall, last - ts)
    acc(phase, :spread, last - Enum.min(ends, fn -> last end))

    if phase == :p1 do
      for {name, i} <- [inbox: 0, nif: 1] do
        acc(:p1, name, Enum.sum(for {_, _, ex} <- recs, do: elem(ex, i)) / n)
      end
    end

    if phase == :p2 do
      for {name, i} <- [view: 0, pack: 1, send: 2, dgrams: 3, gc: 4, udp_n: 5, udp_us: 6, udp_c: 7] do
        acc(:p2, name, Enum.sum(for {_, _, ex} <- recs, do: elem(ex, i)) / n)
      end
    end
  end

  # ---- measurement: one row per tick, for NetherFarm.TickLog
  defp tick_row(tick, t0, ts1, tsb, ts2, t_end, start_lag) do
    if NetherFarm.TickLog.on?() do
      f1 = Process.get({:full, :p1}, [])
      f2 = Process.get({:full, :p2}, [])
      {gcn, gcw, _} = :erlang.statistics(:garbage_collection)
      rq = :erlang.statistics(:run_queue_lengths)
      p2x = fn i -> for {_, _, _, ex} <- f2, do: elem(ex, i) end

      row =
        {tick, t0, start_lag, ts1 - t0, tsb - ts1, ts2 - tsb, t_end - ts2, gcn, gcw, Enum.sum(rq),
         Enum.max(rq), for({_, a, b, _} <- f1, do: b - a), for({_, a, _, _} <- f1, do: a - ts1),
         for({_, a, b, _} <- f2, do: b - a), for({_, a, _, _} <- f2, do: a - ts2), p2x.(0),
         p2x.(1), p2x.(2), p2x.(3), p2x.(4)}

      buf = [row | Process.get(:tl_buf, [])]

      if length(buf) >= 20 do
        NetherFarm.TickLog.rows(:ticks, Enum.reverse(buf))
        Process.put(:tl_buf, [])
      else
        Process.put(:tl_buf, buf)
      end
    end
  end

  # ---- the tail: a histogram of the coordinator's tick, and a line for every tick over 50 ms
  defp tail(tick, t0, ts1, tsb, ts2, t_end) do
    total = t_end - t0
    bucket = min(div(total, 5000), 20)
    hist = Process.get(:hist, %{})
    Process.put(:hist, Map.update(hist, bucket, 1, &(&1 + 1)))
    {wi, w0, w1, wex} = Process.get({:tail, :p2})
    {pi, p0, p1, _} = Process.get({:tail, :p1})

    mq =
      for n <- NetherFarm.Shard.names(),
          pid = Process.whereis(n),
          do: elem(Process.info(pid, :message_queue_len), 1)

    mq = Enum.max(mq, fn -> 0 end)
    Process.put(:mq_max, max(Process.get(:mq_max, 0), mq))

    if total > 50_000 do
      view = if tuple_size(wex) > 0, do: elem(wex, 0), else: 0

      IO.puts(
        :stderr,
        "OVERRUN tick #{tick} (mod1200 #{rem(tick, 1200)}) total #{ms(total)} pre #{ms(ts1 - t0)} p1 #{ms(tsb - ts1)} (slowest shard #{pi} #{ms(p1 - p0)}) " <>
          "build #{ms(ts2 - tsb)} p2 #{ms(t_end - ts2)} (slowest shard #{wi} #{ms(w1 - w0)}, its view #{ms(view)}, its start lag #{ms(w0 - ts2)}) mq_max #{mq}"
      )
    end

    if rem(tick, 1200) < 10 and total > 40_000 do
      IO.puts(:stderr, "JUMP tick #{tick} (mod1200 #{rem(tick, 1200)}) total #{ms(total)}")
    end
  end

  defp ms(us), do: :erlang.float_to_binary(us / 1000, decimals: 1)

  defp tail_line do
    hist = Process.get(:hist, %{})
    n = Enum.sum(Map.values(hist))
    # percentile from 5 ms buckets (upper edge)
    pct = fn q ->
      {b, _} =
        Enum.reduce_while(Enum.sort(hist), {0, 0}, fn {b, c}, {_, acc} ->
          if (acc + c) / max(n, 1) >= q, do: {:halt, {b, acc + c}}, else: {:cont, {b, acc + c}}
        end)

      (b + 1) * 5
    end

    over = for({b, c} <- hist, b >= 10, do: c) |> Enum.sum()

    line =
      "PROF tail: coord tick p50 <#{pct.(0.5)} p99 <#{pct.(0.99)} p100 <#{pct.(1.0)} ms, over 50 ms #{over} of #{n}, shard mq max #{Process.get(:mq_max, 0)}"

    Process.put(:hist, %{})
    Process.put(:mq_max, 0)
    line
  end

  defp acc(phase, key, v), do: Process.put({phase, key}, Process.get({phase, key}, 0) + v)

  defp maybe_print(tick) do
    n = Process.get({:coord, :n})

    if n >= 100 do
      avg = fn phase, key -> Process.get({phase, key}, 0) / n / 1000 end
      f = fn x -> :erlang.float_to_binary(x * 1.0, decimals: 2) end

      line = fn phase ->
        "#{phase}: lag #{f.(avg.(phase, :lag))} avg #{f.(avg.(phase, :avg))} min #{f.(avg.(phase, :min))} max #{f.(avg.(phase, :max))} idle #{f.(avg.(phase, :idle))} spread #{f.(avg.(phase, :spread))} wall #{f.(avg.(phase, :wall))}"
      end

      p2 = fn k -> avg.(:p2, k) end

      IO.puts(
        :stderr,
        "PROF tick #{tick} (ms per tick, mean over 100) coord pre #{f.(avg.(:coord, :pre))} total #{f.(avg.(:coord, :total))}\n" <>
          "PROF #{line.(:p1)}\nPROF p1 per shard: inbox #{f.(avg.(:p1, :inbox))} nif #{f.(avg.(:p1, :nif))}\nPROF #{line.(:build)}\nPROF #{line.(:p2)}\n" <>
          "PROF p2 per shard: view #{f.(p2.(:view))} pack #{f.(p2.(:pack))} send #{f.(p2.(:send))} dgrams/tick #{f.(p2.(:dgrams) * 1000)} minor_gcs #{f.(p2.(:gc) * 1000)} | recv between phases: #{f.(p2.(:udp_n) * 1000)} msgs, #{f.(p2.(:udp_us) / 1000 * 1000)} ms#{rxc_part(p2.(:udp_c) * 1000, f)}\n" <>
          "PROF schedulers #{sched()}\n" <> tail_line()
      )

      for {k, _} <- Process.get(),
          is_tuple(k),
          elem(k, 0) in [:p1, :build, :p2, :coord],
          do: Process.delete(k)
    end
  end

  # NF_RXC=1: how many of the received datagrams C handled (nothing when it handled none: the switch is off)
  defp rxc_part(c, _f) when c == 0, do: ""
  defp rxc_part(c, f), do: " (C handled #{f.(c)})"

  # utilization since the last report: wall time sampled with scheduler_wall_time
  defp sched do
    now = :erlang.statistics(:scheduler_wall_time) |> Enum.sort()
    prev = Process.put(:sched_prev, now)

    if prev do
      {a, t} =
        Enum.zip(prev, now)
        |> Enum.reduce({0, 0}, fn {{_, a0, t0}, {_, a1, t1}}, {a, t} ->
          {a + a1 - a0, t + t1 - t0}
        end)

      per =
        for {{_, a0, t0}, {_, a1, t1}} <- Enum.zip(prev, now),
            do: round(100 * (a1 - a0) / max(t1 - t0, 1))

      "total #{round(100 * a / max(t, 1))}% per scheduler #{inspect(per)}"
    else
      "n/a"
    end
  end
end
