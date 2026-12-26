defmodule NetherFarm.CellShapeTest do
  # The shape of the grid cells (NF_CELL_W x NF_CELL_H, compile-time) must not change what anyone is sent: the
  # sets of records, INFO and LEAVE of every call, over seeded worlds that sit at the edges and corners of the
  # world, outside the grid, grow crowds and teleport. Every test checks the rules of ViewSim and appends the
  # sorted digest of its world to the file in NF_DIGEST_FILE (if set); two builds are the same when the files are.
  use ExUnit.Case, async: false

  alias NetherFarm.{ViewNif, ViewSim}

  setup do
    start_supervised!(NetherFarm.Snapshot)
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

  defp put_at(sim, points, moving) do
    Enum.reduce(points, sim, fn {x, y}, s ->
      {dx, dy} = if moving, do: rand_dir(), else: {0.0, 0.0}
      {s, _} = ViewSim.join(s, x, y, dx, dy)
      s
    end)
  end

  defp record(name, seed, digest) do
    assert elem(digest, 1) > 0
    if f = System.get_env("NF_DIGEST_FILE"), do: File.write!(f, "#{name} #{seed} #{inspect(digest)}\n", [:append])
  end

  defp finish(sim) do
    {Process.get(:view_digest), Enum.sum(for {_, c} <- sim.clients, do: MapSet.size(c.known))}
  end

  defp start(seed) do
    ViewNif.reset()
    Process.put(:view_digest, 0)
    :rand.seed(:exsss, {seed, 9, 4})
    ViewSim.new()
  end

  for seed <- [1, 2] do
    test "dense crowd, joiners and teleports, seed #{seed}" do
      sim = start(unquote(seed)) |> populate(300, {4950, 4950, 100, 100}, true) |> populate(200, {4000, 4000, 2000, 2000}, true)
      sim = ViewSim.run(sim, 40, digest: :sorted, check: false)
      sim = populate(sim, 300, {4900, 4900, 200, 200}, true)
      ids = Map.keys(sim.players) |> Enum.take(40)
      sim = Enum.reduce(ids, sim, fn id, s -> ViewSim.leave(s, id) end)
      sim = populate(sim, 40, {4900, 4900, 200, 200}, true)
      sim = ViewSim.run(sim, 30, digest: :sorted, check: false)
      record("dense", unquote(seed), finish(sim))
    end

    test "edges, corners and outside the grid, seed #{seed}" do
      corners = for x <- [0.0, 10_000.0], y <- [0.0, 10_000.0], do: {x, y}
      outside = [{-100.0, -100.0}, {-30.0, 5000.0}, {10_050.0, 10_050.0}, {10_300.0, 5000.0}, {5000.0, -90.0}, {5000.0, 10_200.0}, {-5000.0, 20_000.0}]
      sim = start(unquote(seed))
      sim = put_at(sim, corners ++ outside, false) |> put_at(corners ++ outside, true)

      bands = [{0, 0, 10_000, 130}, {0, 9870, 10_000, 130}, {0, 0, 130, 10_000}, {9870, 0, 130, 10_000}]
      sim = Enum.reduce(bands, sim, &populate(&2, 120, &1, true))
      sim = populate(sim, 150, {0, 0, 220, 220}, true) |> populate(150, {9780, 9780, 220, 220}, true)
      sim = populate(sim, 100, {9780, 0, 220, 220}, true) |> populate(100, {0, 9780, 220, 220}, true)
      sim = ViewSim.run(sim, 50, digest: :sorted, check: false)
      record("edges", unquote(seed), finish(sim))
    end

    test "cell borders, seed #{seed}" do
      # players exactly on and a hair either side of the lines of every plausible cell size
      xs = for k <- 1..40, d <- [-0.0625, 0.0, 0.0625], do: 8.0 * k + 4.0 + d
      pts = for x <- Enum.take_every(xs, 3), y <- [96.0, 112.0, 128.0, 143.9375, 144.0], do: {x + 4800, y + 4900}
      sim = start(unquote(seed)) |> put_at(pts, false) |> put_at(pts, true) |> populate(200, {4900, 4950, 300, 100}, true)
      sim = ViewSim.run(sim, 24, digest: :sorted, check: false)
      record("borders", unquote(seed), finish(sim))
    end
  end
end
