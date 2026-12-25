# The grid's packed entries at their limits: players at both ends of the grid, on row borders, and exactly at and
# just past the two view radii, each view checked against brute force.
defmodule NetherFarm.GridLimitsTest do
  use ExUnit.Case, async: false
  @moduletag timeout: 300_000
  alias NetherFarm.{ViewNif, Wire}

  # positions in sixteenths
  @lo -1024
  @hi 161_791

  defp world do
    :rand.seed(:exsss, {7, 8, 9})
    clamp = fn v -> v |> max(@lo) |> min(@hi) end

    anchors =
      for x <- [@lo, 0, 1, 80_000, 160_000, @hi], y <- [@lo, -513, -512, -1, 0, 511, 512, 79_871, 79_872, 160_000, 161_279, 161_280, @hi], do: {x, y}

    edges =
      for {x, y} <- anchors,
          {dx, dy} <- [{0, 0}, {804, 0}, {805, 0}, {0, 804}, {0, 805}, {2404, 0}, {2405, 0}, {0, 2404}, {0, 2405}],
          sx <- [-1, 1] do
        {clamp.(x + sx * dx), clamp.(y + sx * dy)}
      end

    rnd =
      for {x, y} <- anchors, _ <- 1..12 do
        {clamp.(x + :rand.uniform(5200) - 2600), clamp.(y + :rand.uniform(5200) - 2600)}
      end

    Enum.uniq(edges) ++ rnd
  end

  test "views at the grid's ends and at both radii match brute force" do
    ViewNif.reset()

    ps =
      for {{xi, yi}, n} <- Enum.with_index(world()) do
        id = if rem(n, 2) == 0, do: 0xFFFF0000 + n, else: n + 1
        {id, ViewNif.slot_alloc(id), xi, yi}
      end

    for k <- 0..5 do
      tick = 100 + k

      ViewNif.put_recs(
        tick,
        for({id, slot, xi, yi} <- ps, do: {Wire.state_record(id, xi / 16, yi / 16, 0), 0, slot, if(rem(slot, 5) == 0, do: 1, else: 0)})
      )

      tables = List.to_tuple(for s <- 0..15, do: ViewNif.build(s))

      for {{id, slot, xi, yi}, i} <- Enum.take_every(Enum.with_index(ps), 3) do
        {spans, total, _bodies} = ViewNif.view(tables, slot, id, xi, yi, tick, [])
        got = for {_, bin} <- spans, <<oid::32-little, _::binary-size(9) <- bin>>, do: oid
        assert length(got) == total

        # a survey on the first call, then by the slot's phase (4 ticks at most)
        last = Process.get({:sv, i})
        survey = last == nil or tick - last >= 4 or Bitwise.band(slot + tick, 3) == 0
        if survey, do: Process.put({:sv, i}, tick)
        r = if survey, do: 2404, else: 804

        want =
          for {oid, _, ox, oy} <- ps, oid != id, (ox - xi) * (ox - xi) + (oy - yi) * (oy - yi) <= r * r, do: oid

        assert Enum.sort(got) == Enum.sort(want), "viewer #{id} at #{xi},#{yi} tick #{tick} survey #{survey}"
      end
    end
  end
end
