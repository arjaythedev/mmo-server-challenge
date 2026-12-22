defmodule NetherFarm.CoordinatorSkipTest do
  use ExUnit.Case, async: true

  alias NetherFarm.Coordinator

  # base 1000, tick 10: the slot of tick 11 is at 1550
  @base 1000
  defp plan(now, skip_ms), do: Coordinator.plan_next(10, @base, now, 50, skip_ms)

  test "on time, or early: the next tick, nothing skipped" do
    assert plan(1500, 50) == {11, @base, 0}
    assert plan(1550, 50) == {11, @base, 0}
  end

  test "late by no more than the threshold: tick + 1 runs late" do
    assert plan(1600, 50) == {11, @base, 0}
  end

  test "late by more than the threshold: the tick whose slot has started" do
    # 51 ms behind tick 11's slot: tick 12's slot started 1 ms ago
    assert plan(1601, 50) == {12, @base, 1}
    assert plan(1649, 50) == {12, @base, 1}
    # 100 ms behind: slots 12 and 13 have passed, 13's started now
    assert plan(1650, 50) == {13, @base, 2}
    # the tick run is always div(now - base, 50) at a 50 ms threshold
    for now <- 1601..2500, do: assert(elem(plan(now, 50), 0) == div(now - @base, 50))
  end

  test "a lower threshold jumps to the first slot not behind by more than the threshold" do
    # 31 ms behind: tick 12's slot is 19 ms ahead, so it is waited for
    assert plan(1581, 30) == {12, @base, 1}
    assert plan(1580, 30) == {11, @base, 0}
    # 81 ms behind: tick 13's slot is 19 ms ahead
    assert plan(1631, 30) == {13, @base, 2}
  end

  test "switch off, or the last tick did not complete (skip_ms nil): never skips" do
    assert plan(1700, nil) == {11, @base, 0}
    assert plan(2000, nil) == {11, @base, 0}
  end

  test "more than a second behind: the schedule restarts from now, nothing is skipped" do
    assert plan(2551, 50) == {11, 2551 - 550, 0}
    assert plan(2551, nil) == {11, 2551 - 550, 0}
    # right at the limit it is still a skip, not a restart
    assert {31, @base, 20} = plan(2550, 50)
  end
end
