defmodule NetherFarm.TerrainTest do
  # The terrain map: the file's parser and rules, the hotspot's redraw and snap against the Rust
  # HotspotPath (crates/common core.rs), spawns, blocked moves, layer masks and the switch (no map = open).
  use ExUnit.Case, async: false

  alias NetherFarm.{Hotspot, Movement, Player, Terrain, ViewNif, Wire}

  @lattice "maps/lattice.txt"

  # ---------------------------------------------------------------- helpers

  # a map text from a list of {col, row} => digit overrides on a base digit, plus header lines
  defp text(cells, base \\ ?1, headers \\ []) do
    rows =
      for r <- 0..399 do
        for c <- 0..399, into: "", do: <<Map.get(cells, {c, r}, base)>>
      end

    Enum.join(headers ++ rows, "\n") <> "\n"
  end

  defp grid!(text) do
    assert {:ok, t} = Terrain.parse(text)
    t
  end

  defp rect(c0..c1//_, r0..r1//_, d), do: for(c <- c0..c1, r <- r0..r1, into: %{}, do: {{c, r}, d})

  # the references are written as `{x, y}` lists, one per seed
  defp assert_path(terrain, seed, points) do
    Enum.reduce(Enum.with_index(points), Hotspot.new(seed, terrain), fn {{x, y}, k}, h ->
      h = Hotspot.seek(h, k)
      assert_in_delta h.x, x, 1.0e-6, "seed #{seed} period #{k}"
      assert_in_delta h.y, y, 1.0e-6, "seed #{seed} period #{k}"
      h
    end)
  end

  # ---------------------------------------------------------------- the file

  describe "parse and validate" do
    test "the lattice: headers, platforms, rules" do
      assert {:ok, {:grid, masks, 3, 2} = t} = Terrain.load(@lattice)
      assert byte_size(masks) == 160_000
      assert Terrain.free?(t, 0) and Terrain.free?(t, 1) and not Terrain.free?(t, 2)
      # a platform cell allows layers 0 and 1, the ground only layer 0
      assert Terrain.allowed?(t, 7712.5, 1712.5, 1)
      assert Terrain.allowed?(t, 7712.5, 1712.5, 0)
      assert Terrain.allowed?(t, 100.0, 100.0, 0)
      refute Terrain.allowed?(t, 100.0, 100.0, 1)
      assert Terrain.hotspot_ok?(t, 7712.5, 1712.5)
      refute Terrain.hotspot_ok?(t, 100.0, 100.0)
      # exactly the 9 platforms of 7 x 7 cells (441)
      assert for(<<m <- masks>>, m == 3, do: 1) |> length() == 441
    end

    test "no header lines: every layer free, the hotspot where the free layers go; CRLF and blank tail" do
      t = grid!(String.replace(text(%{}), "\n", "\r\n") <> "\r\n\r\n")
      assert {:grid, _, 0xF, 0xF} = t
      assert Terrain.validate(t) == :ok
      assert {:grid, _, 7, 3} = grid!(text(%{}, ?1, ["hotspot 3", "free 7"]))
      assert {:grid, _, 7, 7} = grid!(text(%{}, ?1, ["free 7"]))
    end

    test "cells are read with the movement's cell rule: col = x / 25, row = y / 25, clamped" do
      t = grid!(text(%{{3, 5} => ?3, {399, 399} => ?3}))
      assert Terrain.allowed?(t, 3 * 25.0, 5 * 25.0, 1)
      refute Terrain.allowed?(t, 3 * 25.0 - 0.01, 5 * 25.0, 1)
      assert Terrain.allowed?(t, 10_000.0, 10_000.0, 1)
    end

    test "bad files are refused with a reason" do
      ok = text(%{})
      assert {:error, "expected 400 lines, found 399"} = Terrain.parse(ok |> String.trim_trailing("\n") |> String.split("\n") |> tl() |> Enum.join("\n"))
      assert {:error, "line 1 has 3 characters, expected 400"} = Terrain.parse("111\n" <> String.slice(ok, 401..-1//1))
      assert {:error, "line 2 column 4: \"g\" is not a hex digit"} = Terrain.parse(String.replace(ok, ~r/^(.{400}\n.{3})1/s, "\\1g"))
      assert {:error, "header line \"free 0\": expected `free <one hex digit 1-F>`"} = Terrain.parse("free 0\n" <> ok)
      assert {:error, "header line \"hotspot 10\"" <> _} = Terrain.parse("hotspot 10\n" <> ok)
      assert {:error, _} = Terrain.parse("")
    end

    test "the rules the bots check (crates/common map.rs validate)" do
      err = fn cells, base, headers ->
        assert {:error, reasons} = Terrain.validate(grid!(text(cells, base, headers)))
        Enum.join(reasons, "\n")
      end

      # more than 20% blocked: a left band of 81 columns (20.25%)
      assert err.(rect(0..80, 0..399, ?0), ?1, []) =~ "of cells are blocked ('0'); at most 20% may be"
      # a fully blocked aligned 10 x 10 window
      assert err.(rect(10..19, 20..29, ?0), ?1, []) =~ "1 aligned 10x10-cell windows are fully blocked (first at column 10, row 20)"
      # a window that is not aligned is fine: 10 x 10 cells shifted by 5 still touch a neighbour's cell
      assert Terrain.validate(grid!(text(rect(15..24, 20..29, ?0)))) == :ok
      # disconnected: a full-height wall of one column
      assert err.(rect(100..100, 0..399, ?0), ?1, []) =~ "not connected"
      # layer 0 must be free; the hotspot layers must be free; a hotspot cell must exist
      assert err.(%{}, ?1, ["free 2"]) =~ "layer 0 must be free"
      assert err.(%{{5, 5} => ?3}, ?1, ["free 3", "hotspot 4"]) =~ "hotspot layers 4 include locked layers"
      assert err.(%{}, ?1, ["free 3", "hotspot 2"]) =~ "no cell allows a hotspot layer"
      # layer-1 cells (5, 5) and (6, 5) join the rest only through layer 2, which is locked
      cells = %{{5, 5} => ?2, {6, 5} => ?6, {7, 5} => ?4, {8, 5} => ?4, {9, 5} => ?5, {5, 4} => ?1}
      assert err.(cells, ?1, ["free 3", "hotspot 2"]) =~ "free layers not connected"
    end

    test "load reports a missing file and a bad file with its path" do
      assert {:error, [msg]} = Terrain.load("maps/nope.txt")
      assert msg =~ "maps/nope.txt"
      dir = Path.join(System.tmp_dir!(), "nf_terrain_#{System.unique_integer([:positive])}")
      File.mkdir_p!(dir)
      bad = Path.join(dir, "bad.txt")
      File.write!(bad, "111\n")
      assert {:error, [msg]} = Terrain.load(bad)
      assert msg =~ "bad.txt: expected 400 lines"
      File.rm_rf!(dir)
    end
  end

  # ---------------------------------------------------------------- the switch

  describe "the switch" do
    test "no file: the open map, nothing asked of the native step" do
      assert Terrain.open() == :open
      assert Terrain.masks(:open) == :binary.copy(<<1>>, 160_000)
      assert Terrain.free?(:open, 0)
      assert Terrain.hotspot_ok?(:open, 1234.5, 6789.0)
      assert Terrain.snap_hotspot(:open, 123.4, 567.8) == {123.4, 567.8}
    end

    test "run.sh hands the entry's terrain.txt to the server only when the file exists" do
      run = File.read!("run.sh")
      assert run =~ ~s|[ -f terrain.txt ]|
      assert run =~ ~s|export NF_TERRAIN="$PWD/terrain.txt"|
      assert File.exists?(@lattice)
    end

    test "the lattice's masks go to the native movement as they are" do
      {:ok, t} = Terrain.load(@lattice)
      assert Terrain.masks(t) |> byte_size() == 160_000
      assert Terrain.masks(Terrain.sparse(%{{1, 0} => 5})) |> binary_part(0, 3) == <<1, 5, 1>>
    end
  end

  # ---------------------------------------------------------------- the hotspot

  describe "hotspot" do
    # period 0..7 on the lattice (platforms only: hotspot layer 1) from the Rust HotspotPath
    @lattice_refs %{
      777 => [
        {7712.5, 1712.5},
        {7808.340587904877, 4710.968706141528},
        {7811.301371067246, 7710.967245101683},
        {7790.896865192449, 4711.036636547545},
        {4795.197730250216, 4871.618992073809},
        {1795.4136748419155, 4835.6242574848575},
        {4794.8835756740355, 4779.229984706885},
        {7794.752384535737, 4807.285815093386}
      ],
      1 => [
        {1733.1988574605803, 4726.843634026802},
        {4732.193727590028, 4804.495220857061},
        {7730.412527617578, 4701.131652994132},
        {4730.554467397131, 4730.314156834824},
        {4755.192480871966, 7730.212983177475},
        {1755.3446430720428, 7760.428046426239},
        {1753.9681916081424, 4760.428362196028},
        {1704.958700427107, 1760.828710613474}
      ],
      42 => [
        {7820.53860399152, 1788.3410392506835},
        {4821.1224338282545, 1847.524129429627},
        {1821.4049068555332, 1806.3566863141968},
        {1873.0430941100985, 4805.912236327742},
        {4872.296194512442, 4872.851311066875},
        {1873.5416583949564, 4786.4150217272345},
        {1736.5904453052945, 7783.287452317711},
        {4736.150915245932, 7834.639055695792}
      ],
      16045690984503098046 => [
        {4832.84676647243, 7852.230291036487},
        {1835.0531880808326, 7737.1926391389425},
        {1747.9500452706068, 4738.457398656285},
        {1797.4690849385763, 7738.048681599739},
        {1851.9367585976922, 4738.543176932984},
        {1843.036569461052, 1738.556379189812},
        {4843.034388337608, 1742.1739385746814},
        {7842.449161260433, 1801.4277989747914}
      ]
    }

    # one hotspot cell (col 123, row 321): every draw misses and snaps
    @needle_refs %{
      777 => [
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5}
      ],
      1 => [
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5}
      ],
      42 => [
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5}
      ],
      16045690984503098046 => [
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5}
      ]
    }

    # three hotspot cells: (123, 321), (300, 50), (200, 200)
    @tripod_refs %{
      777 => [
        {7512.5, 1262.5},
        {7512.5, 1262.5},
        {5012.5, 5012.5},
        {5012.5, 5012.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5}
      ],
      1 => [
        {5012.5, 5012.5},
        {3087.5, 8037.5},
        {5012.5, 5012.5},
        {5012.5, 5012.5},
        {3087.5, 8037.5},
        {3087.5, 8037.5}
      ],
      42 => [
        {3087.5, 8037.5},
        {3087.5, 8037.5},
        {5012.5, 5012.5},
        {3087.5, 8037.5},
        {5012.5, 5012.5},
        {3087.5, 8037.5}
      ],
      16045690984503098046 => [
        {5012.5, 5012.5},
        {5012.5, 5012.5},
        {5012.5, 5012.5},
        {5012.5, 5012.5},
        {5012.5, 5012.5},
        {3087.5, 8037.5}
      ]
    }

    test "lattice: the redraw lands on a platform, the paths are the Rust ones" do
      {:ok, t} = Terrain.load(@lattice)

      for {seed, points} <- @lattice_refs do
        h = assert_path(t, seed, points)
        assert Terrain.hotspot_ok?(t, h.x, h.y)
      end
    end

    test "when all 1000 draws miss the point snaps to the nearest hotspot cell's centre" do
      needle = grid!(text(%{{123, 321} => ?3}, ?1, ["free 3", "hotspot 2"]))
      for {seed, points} <- @needle_refs, do: assert_path(needle, seed, points)
      assert Hotspot.new(1, needle) |> then(&{&1.x, &1.y}) == {123 * 25 + 12.5, 321 * 25 + 12.5}

      tripod = grid!(text(%{{123, 321} => ?3, {300, 50} => ?3, {200, 200} => ?3}, ?1, ["free 3", "hotspot 2"]))
      for {seed, points} <- @tripod_refs, do: assert_path(tripod, seed, points)
    end

    test "snap: the point itself when its cell is a hotspot cell; the lower cell index wins a tie" do
      t = grid!(text(%{{10, 10} => ?3, {12, 10} => ?3, {11, 9} => ?3}, ?1, ["free 3", "hotspot 2"]))
      assert Terrain.snap_hotspot(t, 10 * 25 + 3.0, 10 * 25 + 4.0) == {253.0, 254.0}
      # equidistant from (11, 9) [row 9: smaller index] and (10, 10), (12, 10): the point is the centre of (11, 10)
      assert Terrain.snap_hotspot(t, 11 * 25 + 12.5, 10 * 25 + 12.5) == {11 * 25 + 12.5, 9 * 25 + 12.5}
      # far away: the nearest of the three
      assert Terrain.snap_hotspot(t, 5000.0, 5000.0) == {12 * 25 + 12.5, 10 * 25 + 12.5}
    end

    test "the hotspot cell test is on the f64 point, the movement's on f32" do
      t = grid!(text(%{{4, 4} => ?3}, ?1, ["free 3", "hotspot 2"]))
      assert Terrain.hotspot_ok?(t, 100.0, 100.0)
      assert Terrain.hotspot_ok?(t, 124.999999, 124.999999)
      refute Terrain.hotspot_ok?(t, 99.999999, 100.0)
      refute Terrain.hotspot_ok?(t, 125.0, 100.0)
    end
  end

  # ---------------------------------------------------------------- spawns

  describe "spawn" do
    test "every spawn is on a cell that allows layer 0" do
      # layer 0 is missing over 18.5% of the world (a layer-1-only band, joined to the rest by a column on each side that allows both)
      band = Map.merge(rect(101..174, 0..399, ?2), Map.merge(rect(100..100, 0..399, ?3), rect(175..175, 0..399, ?3)))
      t = grid!(text(band, ?1, ["free 3", "hotspot 3"]))
      assert Terrain.validate(t) == :ok

      for _ <- 1..3000 do
        {x, y} = Player.spawn_point(t)
        assert Terrain.allowed?(t, x, y, 0)
      end

      assert Terrain.first_cell_centre(grid!(text(rect(0..399, 0..2, ?2))), 0) == {12.5, 3 * 25 + 12.5}
    end
  end

  # ---------------------------------------------------------------- movement into blocked cells

  describe "blocked cells" do
    # a wall of 5 blocked cells (col 100, rows 50..54) on an open map
    @wall_cells for r <- 50..54, into: %{}, do: {{100, r}, ?0}

    test "the movement rule: stop, slide along x, slide along y, corner" do
      t = grid!(text(@wall_cells))
      # walking east into the wall: stays
      assert Movement.step(t, 2497.0, 1300.0, 1.0, 0.0, 0) == {2497.0, 1300.0}
      # diagonal into the wall: slides along y (the x step is blocked)
      assert Movement.step(t, 2497.0, 1300.0, 0.6, 0.8, 0) == {2497.0, 1304.0}
      # a step that stays in a free cell goes through (above the wall)
      assert Movement.step(t, 2497.0, 1240.0, 1.0, 0.0, 0) == {2502.0, 1240.0}
      # same answers as a sparse map with the same blocked cells
      s = Terrain.sparse(Map.new(@wall_cells, fn {k, _} -> {k, 0} end))
      assert Movement.step(s, 2497.0, 1300.0, 0.6, 0.8, 0) == Movement.step(t, 2497.0, 1300.0, 0.6, 0.8, 0)
    end

    test "a blocked cell allows no layer, and the native step agrees with the Elixir one" do
      t = grid!(text(@wall_cells))
      refute Terrain.allowed?(t, 2510.0, 1300.0, 0)
      :ok = ViewNif.p1_reset()
      :ok = ViewNif.p1_terrain(Terrain.masks(t))
      on_exit(fn -> ViewNif.p1_reset() end)

      # six walkers around the wall, 40 ticks each; every tick the native position is the model's
      starts = [{2497.0, 1300.0, 1.0, 0.0}, {2497.0, 1300.0, 0.6, 0.8}, {2497.0, 1300.0, 0.6, -0.8},
                {2530.0, 1300.0, -1.0, 0.0}, {2480.0, 1241.0, 0.7, 1.0}, {2540.0, 1360.0, -0.5, -1.0}]

      for {{x, y, dx, dy}, i} <- Enum.with_index(starts) do
        id = 9000 + i
        slot = ViewNif.slot_alloc(id)
        :ok = ViewNif.p1_open(slot, 0, id, x, y, 0)
        mv = <<slot::16-little, 1::32-little, dx::float-32-little, dy::float-32-little>>
        {ux, uy} = Movement.unit_dir(dx, dy)

        Enum.reduce(1..40, {x, y}, fn tick, {mx, my} ->
          ViewNif.p1_run(0, tick, if(tick == 1, do: mv, else: <<>>))
          {mx, my} = Movement.step(t, mx, my, ux, uy, 0)
          assert {nx, ny, _, _, 0, _, _, _, _} = ViewNif.p1_peek(slot, tick)
          assert {nx, ny} == {mx, my}, "walker #{i} at tick #{tick}"
          assert Terrain.allowed?(t, nx, ny, 0)
          {mx, my}
        end)
      end
    end
  end

  # ---------------------------------------------------------------- layers (REJECT 16 and 17)

  describe "layers" do
    test "LAYER against the cell's mask, then the free layers (Player, the Elixir model)" do
      # free 3: layers 0 and 1; cell (4, 4) allows 0 and 1 (3), (5, 4) layers 0 and 2 (5), (6, 4) layer 0 only
      t = grid!(text(%{{4, 4} => ?3, {5, 4} => ?5}, ?1, ["free 3", "hotspot 3"]))
      at = fn col -> %Player{id: 1, x: col * 25.0 + 3.0, y: 4 * 25.0 + 3.0} end

      assert {%Player{layer: 1}, []} = Player.apply_msg(at.(4), {:layer, 1, 1}, 0, t)
      assert {%Player{layer: 0}, []} = Player.apply_msg(at.(4), {:layer, 1, 0}, 0, t)
      # the cell does not allow it: 16 (the map is checked first, also for a locked layer)
      assert {_, [reject16]} = Player.apply_msg(at.(6), {:layer, 1, 1}, 0, t)
      assert reject16 == Wire.reject(0x04, 16)
      assert {_, [^reject16]} = Player.apply_msg(at.(4), {:layer, 1, 2}, 0, t)
      assert {_, [^reject16]} = Player.apply_msg(at.(4), {:layer, 1, 4}, 0, t)
      # the cell allows layer 2 but it is locked: 17
      assert {%Player{layer: 0}, [reject17]} = Player.apply_msg(at.(5), {:layer, 1, 2}, 0, t)
      assert reject17 == Wire.reject(0x04, 17)
    end
  end

  # "layers on a real shard" is in test/terrain_shard_test.exs (it runs in every receive mode of the shard)
end
