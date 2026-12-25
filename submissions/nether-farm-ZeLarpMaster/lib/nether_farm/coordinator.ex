defmodule NetherFarm.Coordinator do
  @moduledoc """
  The tick clock. It does no per-player work: every 50 ms it runs one tick as two phases over the
  shards, with a barrier after each, and it owns the hotspot path.

    * `:phase1`  each shard applies inputs, moves its players and publishes them to the snapshot
    * barrier    (all 16 shards have published)
    * `:phase2`  each shard builds and sends its players' views from the snapshot
    * barrier    (everyone has read; the snapshot can be cleared for the next tick)

  Ticks are scheduled on the monotonic clock at `base + 50 ms * tick`, so they never drift. A
  tick that overruns is followed by the next one immediately, until the clock is more than a
  second behind, when the schedule restarts from now (the tick counter keeps counting).

  NF_SKIP=1: a tick that starts more than NF_SKIP_MS (default 50) behind its slot is not run late:
  the ticks whose slots have already passed are skipped and the one whose slot has started runs
  instead (`plan_next/5`). Tick numbers still follow the wall clock, so what is counted in ticks
  (cooldowns, rates, crop stages, the hotspot period) keeps its meaning; the bots count the skipped
  numbers as missed ticks. Off unless set; run.sh sets it.

  NF_SKIP_PHASE=1 (only with NF_SKIP=1): the view's 4 survey turns count the ticks that ran instead of the
  tick numbers (`ViewNif.view_skew/1`), so the tick after a skip doesn't carry the skipped tick's surveys on
  top of its own. A far player is still sent every 4th tick that runs; across a skip that is 5 tick numbers.
  """

  use GenServer

  alias NetherFarm.{Config, Core, Hotspot, Prof, Shard, Snapshot, ViewNif}

  @barrier_timeout 2_000
  @report_every 100
  @max_behind_ms 1_000
  @skip_ms_default 50

  def start_link(opts), do: GenServer.start_link(__MODULE__, opts, name: __MODULE__)

  @impl true
  def init(opts) do
    Process.flag(:priority, :high)
    if Prof.full?(), do: :erlang.system_flag(:scheduler_wall_time, true)
    Prof.start_monitor(Prof.full?())
    NetherFarm.TickLog.start()
    NetherFarm.Pool.forget_tables()

    base = System.monotonic_time(:millisecond) + 200
    send_tick_timer(base, 0)

    {:ok,
     %{
       base: base,
       hotspot: Hotspot.new(Keyword.fetch!(opts, :seed), Keyword.fetch!(opts, :terrain)),
       stats: new_stats(),
       prof: Prof.timing?(),
       full: Prof.full?(),
       skip_ms: skip_ms(opts),
       skip_phase: Keyword.get_lazy(opts, :skip_phase, fn -> System.get_env("NF_SKIP_PHASE") == "1" end),
       skips_total: 0
     }}
  end

  @impl true
  def handle_info({:timeout, _ref, {:tick, tick}}, st) do
    t0 = System.monotonic_time(:microsecond)
    start_lag = t0 - (st.base + Core.tick_ms() * tick) * 1000
    st = %{st | hotspot: Hotspot.seek(st.hotspot, div(tick, Core.hotspot_every()))}
    Snapshot.clear()
    NetherFarm.Farm.Clock.set(tick)

    shards = for n <- Shard.names(), pid = Process.whereis(n), do: pid
    hot = st.hotspot
    ts1 = System.monotonic_time(:microsecond)
    for pid <- shards, do: send(pid, {:phase1, tick, hot.x, hot.y, self()})
    {players, ok1} = barrier(1, tick, length(shards))
    tsb = System.monotonic_time(:microsecond)
    for pid <- shards, do: send(pid, {:build, tick, self()})
    {tables, okb} = collect_tables(tick, length(shards))
    t1 = System.monotonic_time(:microsecond)
    for pid <- shards, do: send(pid, {:phase2, tick, self(), tables})
    {_, ok2} = barrier(2, tick, length(shards))
    t2 = System.monotonic_time(:microsecond)
    ok1 = ok1 and okb
    if st.prof, do: Prof.tick(tick, t0, ts1, tsb, t1, t2, start_lag, st.full)

    st = schedule_next(st, tick, ok1 and ok2)
    st = report(st, tick, players, t1 - t0, t2 - t1, ok1 and ok2, start_lag)
    {:noreply, st}
  end

  def handle_info(_other, st), do: {:noreply, st}

  # the 16 `{index, data}` pairs of the build phase, as a tuple in owner order
  defp collect_tables(tick, n), do: collect_tables(tick, n, %{})

  defp collect_tables(_tick, 0, got),
    do: {for(i <- 0..(map_size(got) - 1), do: Map.fetch!(got, i)) |> List.to_tuple(), true}

  defp collect_tables(tick, n, got) do
    receive do
      {:prof, _, _, _, _, _, _} = m ->
        Prof.add(m)
        collect_tables(tick, n, got)

      {:done, :build, idx, ^tick, blob} ->
        collect_tables(tick, n - 1, Map.put(got, idx, blob))

      {:done, _, _, _, _} ->
        collect_tables(tick, n, got)
    after
      @barrier_timeout ->
        IO.puts(:stderr, "tick #{tick}: #{n} shard(s) missed the build")
        {List.duplicate({<<>>, <<>>}, Config.shards()) |> List.to_tuple(), false}
    end
  end

  # wait for `n` shards to finish `phase` of `tick`; returns {players published, all arrived}
  defp barrier(phase, tick, n), do: barrier(phase, tick, n, 0)

  defp barrier(_phase, _tick, 0, players), do: {players, true}

  defp barrier(phase, tick, n, players) do
    receive do
      {:prof, _, _, _, _, _, _} = m ->
        Prof.add(m)
        barrier(phase, tick, n, players)

      {:done, ^phase, _idx, ^tick, count} ->
        barrier(phase, tick, n - 1, players + count)

      {:done, _, _, _, _} ->
        barrier(phase, tick, n, players)
    after
      @barrier_timeout ->
        IO.puts(:stderr, "tick #{tick}: #{n} shard(s) missed phase #{phase}")
        {players, false}
    end
  end

  defp schedule_next(st, tick, ok) do
    now = System.monotonic_time(:millisecond)
    {next, base, skipped} = plan_next(tick, st.base, now, Core.tick_ms(), if(ok, do: st.skip_ms))
    total = st.skips_total + skipped
    # every view of `tick` is done: a skip never follows a barrier that timed out
    if skipped > 0 and st.skip_phase, do: ViewNif.view_skew(total)
    send_tick_timer(base, next)
    %{st | base: base, skips_total: total, stats: Map.update!(st.stats, :skips, &(&1 + skipped))}
  end

  @doc """
  What follows `tick`, when the clock reads `now` (ms) on the schedule `base`: `{next, base, skipped}`.

    * more than `@max_behind_ms` behind the slot of `tick + 1`: the schedule restarts from now and
      `tick + 1` runs at once (nothing is skipped: the counter just keeps counting);
    * `skip_ms` given and the slot of `tick + 1` is more than `skip_ms` past: the next tick is the
      first whose slot is not behind by more than `skip_ms` (the one whose slot has started when
      `skip_ms` is a whole tick), `skipped` numbers later than `tick + 1`;
    * otherwise `tick + 1`, run late if it must.

  `skip_ms` is nil when skipping is off, or when the tick that just ran did not complete (a barrier
  timed out: a straggler may still read the table of its parity, so the next tick number must be
  the odd step of an ordinary tick).
  """
  def plan_next(tick, base, now, tick_ms, skip_ms) do
    next = tick + 1
    lag = now - (base + tick_ms * next)

    cond do
      lag > @max_behind_ms -> {next, now - tick_ms * next, 0}
      skip_ms != nil and lag > skip_ms ->
        skipped = div(lag + tick_ms - skip_ms, tick_ms)
        {next + skipped, base, skipped}

      true -> {next, base, 0}
    end
  end

  # NF_SKIP=1 (or `skip: true`) turns skipping on; NF_SKIP_MS / `skip_ms:` is its lag threshold
  defp skip_ms(opts) do
    on? = Keyword.get_lazy(opts, :skip, fn -> System.get_env("NF_SKIP") == "1" end)

    if on? do
      Keyword.get_lazy(opts, :skip_ms, fn ->
        case Integer.parse(System.get_env("NF_SKIP_MS") || "") do
          {ms, ""} when ms >= 1 -> ms
          _ -> @skip_ms_default
        end
      end)
    end
  end

  defp send_tick_timer(base, tick) do
    :erlang.start_timer(base + Core.tick_ms() * tick, self(), {:tick, tick}, abs: true)
  end

  # ------------------------------------------------------------------ a status line every 5 s

  # datagrams the kernel refused since the start (a full send buffer), all shards together
  defp drops(slot \\ 1) do
    case :persistent_term.get({NetherFarm, :drops}, nil) do
      nil -> 0
      ref -> :counters.get(ref, slot)
    end
  end

  # NF_RXDRAIN=1: datagrams drained in this window and the largest single drain (read and reset)
  defp rx_stats do
    case :persistent_term.get({NetherFarm, :rx}, nil) do
      nil -> ""
      rx -> " | rx drained #{:atomics.exchange(rx, 1, 0)} max #{:atomics.exchange(rx, 2, 0)}#{rxc_stats(rx)}"
    end
  end

  # NF_RXC=1: how many of the drained datagrams the C fast path handled (read and reset)
  defp rxc_stats(rx), do: if(:atomics.info(rx).size >= 3, do: " c-handled #{:atomics.exchange(rx, 3, 0)}", else: "")

  # NF_SKIP=1: ticks skipped in this window and since the start (appended last; nothing when the switch is off)
  defp skip_stats(%{skip_ms: nil}, _s), do: ""
  defp skip_stats(st, s), do: " | tick-skips #{s.skips} total #{st.skips_total}"

  defp new_stats, do: %{ticks: 0, p1: 0, p2: 0, worst: 0, late: 0, lag: 0, skips: 0}

  defp report(st, tick, players, p1, p2, ok, start_lag) do
    s = st.stats
    late = if p1 + p2 > Core.tick_ms() * 1000 or not ok, do: 1, else: 0

    s = %{
      s
      | ticks: s.ticks + 1,
        p1: s.p1 + p1,
        p2: s.p2 + p2,
        worst: max(s.worst, p1 + p2),
        late: s.late + late,
        lag: max(s.lag, start_lag)
    }

    if s.ticks >= @report_every do
      ms = fn us -> Float.round(us / s.ticks / 1000, 2) end

      IO.puts(
        :stderr,
        "tick #{tick} | online #{players} | avg phase1 #{ms.(s.p1)}ms phase2 #{ms.(s.p2)}ms | worst #{Float.round(s.worst / 1000, 1)}ms | late #{s.late} | max start lag #{Float.round(s.lag / 1000, 1)}ms | send drops #{drops()} | send errors #{drops(2)} | sent dgrams #{drops(3)} syscalls #{drops(4)} msgs #{drops(5)} gso #{NetherFarm.ViewNif.sess_gso_enabled()} | view errors #{drops(6)} skipped #{drops(7)}#{rx_stats()}#{skip_stats(st, s)}"
      )

      %{st | stats: new_stats()}
    else
      %{st | stats: s}
    end
  end
end
