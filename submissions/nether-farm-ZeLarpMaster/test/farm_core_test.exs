defmodule NetherFarm.FarmCoreTest do
  # Stage 1a, over UDP against real shards with the ticks run by the test: FARM_INFO and INV after
  # WELCOME, LOOT after a USE, rank points and grace, the flags byte. The core stays as it was.
  # every receive mode of the shards (FarmNet.modes/0): the fallback gen_udp active, the shipped drain, the drain with rxc
  use ExUnit.Case, async: false, parameterize: NetherFarm.FarmNet.modes()

  alias NetherFarm.{Farm, FarmNet, Wire}
  alias NetherFarm.Farm.Balance

  setup %{mode: mode} do
    {:ok, world: FarmNet.start_world(hotspot: {5000.0, 6000.0}, mode: mode)}
  end

  defp ops(log), do: Enum.map(log, &elem(&1, 0))
  defp find(log, op), do: Enum.find_value(log, fn {o, p} -> if o == op, do: p end)

  test "WELCOME, HOTSPOT, FARM_INFO, INV, in that order, to a plain newcomer", %{world: w} do
    c = FarmNet.connect(w, 0, "bob")
    first = ops(c.log) |> Enum.reject(&(&1 in [0x82, 0x87, 0x83, 0x84]))
    assert Enum.take(first, 4) == [0x81, 0x86, 0xA0, 0xA1]
    assert {0xA0, <<2, 0::64>>} in c.log
    # coins 0, plot cap 6, none used, rank 0, 0 points, next rank at 20, scythe 0, can 0, grace 0, and 6 seeds of crop 1 (item 17)
    assert find(c.log, 0xA1) == <<0::64, 6::16-little, 0::16, 0, 0::32, 20::32-little, 0, 0, 0, 1, 17, 6::32-little, 0::64>>
    assert FarmNet.inv(find(c.log, 0xA1)).items == %{17 => 6}
  end

  test "the frames of the spec, byte for byte" do
    assert Wire.farm_info(2, 9) == <<10, 0, 0xA0, 2, 9::64-little>>
    f = Wire.inv(1, 2, 3, 1, 4, 5, 2, 1, 7, [{0, 7}, {17, 1}], 99)

    assert f ==
             <<1 + 8 + 2 + 2 + 1 + 4 + 4 + 3 + 1 + 10 + 8::16-little, 0xA1, 1::64-little, 2::16-little, 3::16-little, 1, 4::32-little, 5::32-little, 2, 1, 7, 2, 0,
               7::32-little, 17, 1::32-little, 99::64-little>>

    assert Wire.loot(9, [{1, 2}, {3, 1}], 5, 1) == <<1 + 4 + 1 + 6 + 3::16-little, 0xA5, 9::32-little, 2, 1, 2::16-little, 3, 1::16-little, 5::16-little, 1>>
    assert Wire.sold(1, 70, 60, 99) == <<18, 0, 0xA6, 1, 70::32-little, 60::32-little, 99::64-little>>
    assert Wire.chunk_drop(-1, 2) == <<9, 0, 0xA3, -1::32-signed-little, 2::32-little>>
    assert Wire.chunk(1, 2, [{3, 1, 2, 3, 7, 9}]) == <<1 + 8 + 2 + 12::16-little, 0xA2, 1::32-little, 2::32-little, 1::16-little, 3, 1, 2, 3, 7::32-little, 9::32-little>>
    e = Wire.tile_entry(-3, 4, 1, 0, 3, 5, 6)
    assert Wire.tiles(77, [e]) == <<1 + 4 + 2 + 19::16-little, 0xA4, 77::32-little, 1::16-little, e::binary>>
    assert byte_size(e) == 19
    # the client's messages parse (and a malformed one, or an old opcode, is ignored like any 0xA0+ opcode)
    assert Wire.parse_frames(Wire.plant_frame(1, 2, 3)) == {:ok, [{:plant, 1, 2, 3}]}
    assert Wire.parse_frames(Wire.water_frame(1, 2) <> Wire.water_frame(1, 2, true) <> Wire.harvest_frame(3, 4)) == {:ok, [{:water, 1, 2, false}, {:water, 1, 2, true}, {:harvest, 3, 4}]}
    assert Wire.parse_frames(Wire.sell_frame(1) <> Wire.buy_frame(2, 0, 300)) == {:ok, [{:sell, 1}, {:buy, 2, 0, 300}]}
    assert Wire.parse_frames(<<9, 0, 0xA1, 1, 0, 0, 0, 2, 0, 0, 0>>) == {:ok, [:ext]}
    assert Wire.parse_frames(<<10, 0, 0xA3, 1, 0, 0, 0, 2, 0, 0, 0, 2>>) == {:ok, [:ext]}
    assert Wire.parse_frames(<<2, 0, 0xB0, 1>>) == {:ok, [:ext]}
  end

  test "a USE: RESULT, then one LOOT for its seq and nothing else; the item follows the core tier", %{world: w} do
    c = FarmNet.connect(w, 0, "amy")
    c = FarmNet.clear(c) |> FarmNet.act(Wire.use_frame(41))
    FarmNet.tick(w)
    {c, _} = FarmNet.await(c, fn log -> Enum.any?(log, &match?({0xA5, _}, &1)) end)
    FarmNet.tick(w, 3)
    c = FarmNet.drain(c)
    assert c.log |> ops() |> Enum.filter(&(&1 in [0x85, 0xA5, 0xA1, 0x88])) == [0x85, 0xA5]
    <<41::32-little, outcome::16-little, balance::64-little>> = find(c.log, 0x85)
    {41, [{item, 1}], 0, 0} = FarmNet.loot(find(c.log, 0xA5))
    assert item in (case outcome do 0 -> [0]; 1 -> [17, 18]; 2 -> [19, 20]; 3 -> [21]; 4 -> [6]; 5 -> [7] end)
    {_, reward} = Enum.at(NetherFarm.Core.use_table(), outcome)
    assert balance == reward
    assert FarmNet.farm_of(c).items == %{17 => 6} |> Map.update(item, 1, &(&1 + 1))
    assert FarmNet.farm_of(c).coins == 0
  end

  test "every tier's item; the coin flips of the seeds are both" do
    for {tier, items} <- [{0, [0]}, {1, [17, 18]}, {2, [19, 20]}, {3, [21]}, {4, [6]}, {5, [7]}] do
      got =
        for _ <- 1..100, into: MapSet.new() do
          {p, _} = Farm.Play.join(%NetherFarm.Player{id: 1, slot: 1, last_outcome: tier})
          {p, [loot]} = Farm.Play.after_use(p, 3, 10, false)
          {3, [{item, 1}], 0, 0} = FarmNet.loot(binary_part(loot, 3, byte_size(loot) - 3))
          assert p.farm.items[item] == (if item == 17, do: 7, else: 1)
          item
        end

      assert MapSet.equal?(got, MapSet.new(items))
    end
  end

  test "the cooldown reject has no loot and no INV", %{world: w} do
    c = FarmNet.connect(w, 0, "cy")
    c = FarmNet.clear(c) |> FarmNet.act(Wire.use_frame(1))
    FarmNet.tick(w)
    c = FarmNet.act(c, Wire.use_frame(2))
    FarmNet.tick(w)
    {c, _} = FarmNet.await(c, fn log -> Enum.any?(log, &match?({0x88, _}, &1)) end)
    c = FarmNet.drain(c)
    assert Enum.count(c.log, fn {op, _} -> op == 0xA5 end) == 1
    assert Enum.count(c.log, fn {op, _} -> op == 0xA1 end) == 0
    # the whole second passes: the next USE is accepted again
    FarmNet.tick(w, 20)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.use_frame(3))
    FarmNet.tick(w)
    {_c, _} = FarmNet.await(c, fn log -> Enum.any?(log, &match?({0xA5, _}, &1)) end)
  end

  test "swinging: bit 0 of TICK_END's flags is set for 20 ticks after a USE, and the others see it", %{world: w} do
    a = FarmNet.connect(w, 0, "swinger")
    b = FarmNet.connect(w, 1, "watcher")
    FarmNet.teleport(a, 3000, 3000)
    FarmNet.teleport(b, 3020, 3000)
    FarmNet.tick(w, 5)
    a = FarmNet.clear(a) |> FarmNet.act(Wire.use_frame(5))
    b = FarmNet.clear(b)
    use_tick = Farm.Clock.now() + 1
    FarmNet.tick(w, 30)
    {a, _} = FarmNet.await(a, fn log -> length(log) > 60 end)
    a = FarmNet.drain(a)
    tes = for {0x87, p} <- a.log, do: FarmNet.tick_end(p)
    flagged = for te <- tes, te.flags != 0, do: te
    assert Enum.all?(flagged, &(&1.flags == 1))
    assert Enum.map(flagged, & &1.tick) == Enum.to_list(use_tick..(use_tick + 19))
    b = FarmNet.drain(b)
    seen = for {0x82, p} <- b.log, {id, _, _, f} <- elem(FarmNet.state(p), 1), id == a.id, do: f
    assert 1 in seen and 0 in seen
  end

  test "a swing in the Blessing gives its rank points (2) and 1 grace; a rank changes the flags bits 1-3 and sends INV; outside, nothing", %{world: w} do
    c = FarmNet.connect(w, 0, "holy")
    FarmNet.teleport(c, 3000, 3000)
    c = FarmNet.act(c, Wire.use_frame(1))
    FarmNet.tick(w)
    assert FarmNet.farm_of(c).points == 0 and FarmNet.farm_of(c).grace == 0
    # inside: the LOOT says 2 points and 1 grace, and no INV
    FarmNet.teleport(c, 5000, 6199)
    FarmNet.tick(w, 20)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.use_frame(2))
    FarmNet.tick(w, 3)
    {c, _} = FarmNet.await(c, fn log -> Enum.any?(log, &match?({0xA5, _}, &1)) end)
    assert Balance.blessing_points() == 2
    assert {2, [_], 2, 1} = FarmNet.loot(find(c.log, 0xA5))
    refute Enum.any?(c.log, &match?({0xA1, _}, &1))
    assert FarmNet.farm_of(c).points == 2 and FarmNet.farm_of(c).grace == 1
    # the swing that reaches 20 points is rank 1: INV, and the flags say so for others
    FarmNet.set_farm(c, fn f -> %{f | points: 19, grace: 30, swing_until: 0} end)
    FarmNet.tick(w, 20)
    c = FarmNet.clear(c) |> FarmNet.act(Wire.use_frame(3))
    FarmNet.tick(w, 3)
    {c, _} = FarmNet.await(c, fn log -> Enum.any?(log, &match?({0xA1, _}, &1)) end)
    inv = FarmNet.inv(find(c.log, 0xA1))
    assert inv.points == 21 and inv.rank == 1 and inv.next == 60 and inv.grace == 30
    # the can holds 30: the grace stays at the top and the LOOT says it gave none
    assert {3, [_], 2, 0} = FarmNet.loot(find(c.log, 0xA5))
    c = FarmNet.drain(c)
    flags = for {0x87, p} <- c.log, do: FarmNet.tick_end(p).flags
    assert 0b11 in flags
    FarmNet.tick(w, 30)
    c = FarmNet.drain(c)
    assert for({0x87, p} <- c.log, do: FarmNet.tick_end(p).flags) |> List.last() == 0b10
  end
end
