defmodule NetherFarm.MovementTest do
  use ExUnit.Case, async: true

  alias NetherFarm.{Movement, Terrain}
  import NetherFarm.Core, only: [f32: 1]

  # Reference values come from the Rust side (crates/common core::unit_dir / step_terrain),
  # printed as f32 bit patterns by a throwaway program.
  defp f(bits) do
    <<v::float-32>> = <<bits::32>>
    v
  end

  defp bits(v) do
    <<b::32>> = <<v::float-32>>
    b
  end

  test "f32 rounds to the nearest single float" do
    assert f32(0.1) == f(0x3DCCCCCD)
    assert f32(16_777_217.0) == 16_777_216.0
    assert_raise MatchError, fn -> f32(1.0e300) end
  end

  @dirs [
    {0x40400000, 0xC0800000, 0x3F19999A, 0xBF4CCCCD},
    {0x3F800000, 0x3F800000, 0x3F3504F3, 0x3F3504F3},
    {0x3E99999A, 0x3F333333, 0x3EC9AFCB, 0x3F6B4D16},
    {0xC0200000, 0x3DCCCCCD, 0xBF7FCBA3, 0x3D23B587},
    {0x3F800000, 0x00000000, 0x3F800000, 0x00000000},
    {0x00000000, 0xC0E00000, 0x00000000, 0xBF800000},
    # shorter than 1e-6: stop
    {0x33D6BF95, 0x00000000, 0x00000000, 0x00000000}
  ]

  test "unit_dir matches core::unit_dir bit for bit" do
    for {dx, dy, ux, uy} <- @dirs do
      {gx, gy} = Movement.unit_dir(f(dx), f(dy))
      assert {bits(gx), bits(gy)} == {ux, uy}, "dir #{dx} #{dy}"
    end
  end

  test "zero and overflowing vectors stop" do
    assert Movement.unit_dir(0.0, 0.0) == {0.0, 0.0}
    # dx * dx overflows f32: not finite, so stop
    assert Movement.unit_dir(3.0e38, 0.0) == {0.0, 0.0}
  end

  # {start x, start y, dx, dy, [{tick, x, y}]}, all f32 bit patterns
  @walks [
    {0x459C4000, 0x459C4000, 0x40400000, 0xC0800000,
     [{50, 0x45A0F000, 0x45960000}, {150, 0x45AA5000, 0x45898000}, {300, 0x45B86000, 0x456D8000}]},
    {0x42F6CCCD, 0x461A5200, 0x3F800000, 0x3F800000,
     [{50, 0x4396169E, 0x461C4000}, {200, 0x444FA053, 0x461C4000}, {400, 0x44C03382, 0x461C4000}]},
    # runs into the east edge, then the north edge
    {0x461AB000, 0x41200000, 0x3E99999A, 0x3F333333, [{50, 0x461C39F2, 0x436FC93E}, {100, 0x461C4000, 0x43EAC94F}]},
    # the corner: clamped to (0, 0)
    {0x41200000, 0x41200000, 0xBF800000, 0xBF800000, [{10, 0x00000000, 0x00000000}]}
  ]

  test "open-map walks match core::step_terrain bit for bit" do
    for {sx, sy, dx, dy, checks} <- @walks do
      {ux, uy} = Movement.unit_dir(f(dx), f(dy))
      last = checks |> Enum.map(&elem(&1, 0)) |> Enum.max()

      {_, seen} =
        Enum.reduce(1..last, {{f(sx), f(sy)}, %{}}, fn i, {{x, y}, seen} ->
          {x, y} = Movement.step(Terrain.open(), x, y, ux, uy, 0)
          {{x, y}, Map.put(seen, i, {bits(x), bits(y)})}
        end)

      for {i, x, y} <- checks, do: assert(seen[i] == {x, y}, "walk #{sx} #{sy} tick #{i}")
    end
  end

  describe "terrain: slide along walls (references from core::step_terrain)" do
    # cell (4, 4) covers x, y in [100, 125) and only allows layer 1
    test "stopped by a wall, then sliding along x, along y, or stuck in a corner" do
      {ux, uy} = Movement.unit_dir(1.0, 1.0)
      one = Terrain.sparse(%{{4, 4} => 2})
      two = Terrain.sparse(%{{4, 4} => 2, {4, 3} => 2})
      three = Terrain.sparse(%{{4, 4} => 2, {4, 3} => 2, {3, 4} => 2})

      assert Movement.step(Terrain.sparse(%{{4, 4} => 2}), 97.0, 110.0, 1.0, 0.0, 0) == {97.0, 110.0}
      assert Movement.step(one, 98.0, 98.0, ux, uy, 0) |> then(fn {x, y} -> {bits(x), bits(y)} end) == {0x42CB1232, 0x42C40000}
      assert Movement.step(two, 98.0, 98.0, ux, uy, 0) |> then(fn {x, y} -> {bits(x), bits(y)} end) == {0x42C40000, 0x42CB1232}
      assert Movement.step(three, 98.0, 98.0, ux, uy, 0) == {98.0, 98.0}
    end

    test "layers: the open map allows layer 0 only" do
      assert Movement.step(Terrain.open(), 100.0, 100.0, 1.0, 0.0, 1) == {100.0, 100.0}
      assert Terrain.allowed?(Terrain.open(), 5.0, 5.0, 0)
      refute Terrain.allowed?(Terrain.open(), 5.0, 5.0, 1)
    end

    test "cells: floor(x / 25) clamped, so x = 10000 is cell 399" do
      assert Terrain.cell_of(10_000.0, 10_000.0) == {399, 399}
      assert Terrain.cell_of(24.999, 25.0) == {0, 1}
    end
  end
end
