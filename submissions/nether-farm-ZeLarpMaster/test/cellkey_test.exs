defmodule NetherFarm.CellkeyTest do
  # NF_CELLKEY works out the grid cell of a record when it is published, not in each of the 16 strip builds: every call of the view must
  # give the same bytes, records, INFO and LEAVE, with the switch off and on. The same seeded worlds run twice and
  # the hash of every call's whole result is compared.
  use ExUnit.Case, async: false
  @moduletag timeout: 300_000

  alias NetherFarm.{ViewNif, ViewSim}

  setup do
    start_supervised!(NetherFarm.Snapshot)
    was = ViewNif.view_cellkey(false)
    on_exit(fn -> ViewNif.view_cellkey(was) end)
    :ok
  end

  defp rand_dir do
    a = :rand.uniform() * 6.283185307
    {:math.cos(a), :math.sin(a)}
  end

  defp populate(sim, n, {x0, y0, w, h}, moving) do
    Enum.reduce(1..n//1, sim, fn _, s ->
      {dx, dy} = if moving, do: rand_dir(), else: {0.0, 0.0}
      {s, _id} = ViewSim.join(s, x0 + :rand.uniform() * w, y0 + :rand.uniform() * h, dx, dy)
      s
    end)
  end

  # the world of `seed`: a crowd that grows past its first bitmap size, walkers coming and going, and a lost call now and then
  defp run_world(seed, on?) do
    ViewNif.reset()
    ViewNif.view_cellkey(on?)
    Process.put(:view_digest, 0)
    :rand.seed(:exsss, {seed, 5, 6})

    sim =
      ViewSim.new()
      |> populate(250, {4900, 4900, 150, 150}, true)
      |> populate(250, {2000, 2000, 1500, 1500}, true)

    lost = fn id, tick ->
      cond do
        tick < 110 -> nil
        rem(id * 7 + tick, 23) == 0 -> :after
        rem(id + tick, 41) == 0 -> :before
        true -> nil
      end
    end
    sim = ViewSim.run(sim, 60, digest: true, lost: lost)
    # more joiners: the bitmaps outgrow their words
    sim = populate(sim, 400, {4800, 4800, 300, 300}, true)
    sim = ViewSim.run(sim, 40, digest: true)
    {Process.get(:view_digest), Enum.sum(for {_, c} <- sim.clients, do: MapSet.size(c.known))}
  end

  for seed <- [1, 2, 3] do
    test "seed #{seed}: the same bytes with the switch off and on" do
      off = run_world(unquote(seed), false)
      on = run_world(unquote(seed), true)
      assert elem(off, 0) != 0 and elem(off, 1) > 1000
      assert on == off
    end
  end
end
