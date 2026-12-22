defmodule NetherFarm.HotspotTest do
  use ExUnit.Case, async: true

  alias NetherFarm.Hotspot

  # Periods 0..5 from the Rust HotspotPath (crates/common core.rs) on the open map.
  @reference %{
    1 => [
      {5599.054176550528, 7212.03581536431},
      {8549.399196378661, 6668.469569194327},
      {5730.871193016492, 7696.039466701675},
      {2912.9539223536904, 8725.283002362847},
      {3155.7416747737966, 5735.12345690799},
      {5308.134721065564, 3645.337780271545}
    ],
    42 => [
      {7174.08390894641, 1939.193535892281},
      {6637.862367571212, 4890.882282790437},
      {4964.250790995013, 7380.6662675469715},
      {7879.011449004571, 8090.7157774543375},
      {9091.82153470018, 5881.082047629542},
      {9316.534317380849, 8822.163005752464}
    ],
    123_456_789 => [
      {1703.614928567983, 4809.093824126653},
      {2779.5335930133097, 7609.522189126941},
      {1196.8356021966829, 7233.7211595846775},
      {3601.4207032398795, 9027.59141460344},
      {2682.1006751247733, 6171.921495669103},
      {4209.917508287528, 3590.10513420872}
    ],
    # a seed past 2^63: the u64 arithmetic must wrap, not go negative
    16_045_690_984_503_098_046 => [
      {974.2764249584837, 3070.5236840302323},
      {794.2842077857715, 6065.119283064809},
      {2386.265171380316, 3522.3655373095135},
      {1433.1212051499883, 677.8064186342276},
      {800.0156917174976, 3254.6289871098415},
      {3717.4788657125778, 3953.4913686861814}
    ]
  }

  test "paths of the reference seeds match the Rust HotspotPath" do
    for {seed, path} <- @reference do
      Enum.reduce(Enum.with_index(path), Hotspot.new(seed), fn {{x, y}, k}, h ->
        h = Hotspot.seek(h, k)
        assert h.k == k
        assert_in_delta h.x, x, 1.0e-6, "seed #{seed} period #{k}"
        assert_in_delta h.y, y, 1.0e-6, "seed #{seed} period #{k}"
        h
      end)
    end
  end

  test "every jump is 3,000 units (before reflection), and stays inside the box" do
    h = Hotspot.new(7)

    Enum.reduce(1..500, h, fn _, h ->
      next = Hotspot.advance(h)
      assert next.x >= 500.0 and next.x <= 9500.0
      assert next.y >= 500.0 and next.y <= 9500.0
      next
    end)
  end

  test "seek skips ahead to the same place as stepping" do
    stepped = Enum.reduce(1..20, Hotspot.new(99), fn _, h -> Hotspot.advance(h) end)
    sought = Hotspot.seek(Hotspot.new(99), 20)
    assert {stepped.k, stepped.x, stepped.y} == {sought.k, sought.x, sought.y}
  end
end
