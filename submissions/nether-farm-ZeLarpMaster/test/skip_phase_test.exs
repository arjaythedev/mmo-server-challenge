defmodule NetherFarm.SkipPhaseTest do
  # NF_SKIP_PHASE: after skipped tick numbers, the view's survey turns count the ticks that ran.
  use ExUnit.Case, async: false

  alias NetherFarm.{Snapshot, ViewNif, ViewSim, Wire}

  setup do
    start_supervised!(Snapshot)
    ViewNif.reset()
    on_exit(fn -> ViewNif.view_skew(0) end)
    :rand.seed(:exsss, {7, 8, 9})
    :ok
  end

  defp populate(sim, n, {x0, y0, w, h}) do
    Enum.reduce(1..n, sim, fn _, s ->
      a = :rand.uniform() * 6.283185307
      {s, _} = ViewSim.join(s, x0 + :rand.uniform() * w, y0 + :rand.uniform() * h, :math.cos(a), :math.sin(a))
      s
    end)
  end

  # which of the 400 slots' viewers survey on the tick: those sent their far neighbour
  defp surveys(viewers, tick) do
    Snapshot.publish(
      16,
      for({id, slot, x, y} <- viewers, do: {Wire.state_record(id, x, y, 0), Snapshot.cell(x, y), slot, 0}),
      tick
    )

    tables = List.to_tuple(for o <- 0..15, do: Snapshot.build(o))

    Enum.count(viewers, fn {id, slot, x, y} ->
      {_spans, total, _bodies} = ViewNif.view(tables, slot, id, trunc(x * 16), trunc(y * 16), tick, [])
      total > 0
    end)
  end

  # 200 pairs, the two of a pair 100 apart (far), the pairs out of each other's sight
  defp pairs do
    for k <- 0..199, side <- 0..1 do
      id = Snapshot.next_id()
      Snapshot.put_info(id, Wire.info(id, "p#{id}"))
      {id, ViewNif.slot_alloc(id), 200.0 + rem(k, 20) * 400 + side * 100, 200.0 + div(k, 20) * 400}
    end
  end

  for {name, phase, after_skip} <- [{"off: two turns land on it", false, 200}, {"on: one turn", true, 100}] do
    test "the surveys of the tick after a skip, #{name}" do
      v = pairs()
      assert surveys(v, 100) == 400
      for t <- 101..107, do: surveys(v, t)
      assert surveys(v, 108) == 100
      if unquote(phase), do: ViewNif.view_skew(1)
      assert surveys(v, 110) == unquote(after_skip)
      # and every viewer has had its turn 4 ticks that ran after the last one
      assert Enum.sum(for t <- 111..113, do: surveys(v, t)) == 400 - unquote(after_skip) + if(unquote(phase), do: 0, else: 100)
    end
  end

  test "the rules hold in ticks that ran, whatever is skipped: walkers, joins, leaves, lost calls" do
    sim = ViewSim.new() |> populate(150, {4900, 4900, 200, 200}) |> populate(150, {2000, 2000, 900, 900})
    lost = fn id, tick -> if rem(id * 7 + tick, 29) == 0, do: :after end

    Enum.reduce(1..80, sim, fn i, s ->
      s = if rem(i, 3) == 0, do: ViewSim.skip(s, Enum.random([1, 1, 1, 2, 5, 19]), phase: true), else: s
      s = if rem(i, 4) == 0, do: ViewSim.leave(s, Enum.random(Map.keys(s.players))), else: s
      s = if rem(i, 2) == 0, do: populate(s, 2, {4900, 4900, 200, 200}), else: s
      ViewSim.step(s, lost: lost)
    end)
  end

  test "a native player stays fresh for 4 ticks that run, across skips" do
    slot = ViewNif.slot_alloc(77)
    ViewNif.view_skew(3)
    :ok = ViewNif.p1_open(slot, 0, 77, 100.0, 100.0, 50)
    fresh = fn tick ->
      ViewNif.p1_run(0, tick, <<>>)
      elem(ViewNif.p1_peek(slot, tick), 7)
    end
    assert fresh.(50) == 1
    ViewNif.view_skew(8)
    assert for(t <- 56..60, do: fresh.(t)) == [1, 1, 1, 0, 0]
    ViewNif.p1_close(slot)
  end

  test "view_skew takes a count" do
    assert_raise ArgumentError, fn -> ViewNif.view_skew(-1) end
    assert_raise ArgumentError, fn -> ViewNif.view_skew(:a) end
  end
end
