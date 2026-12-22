defmodule NetherFarm.FarmPlayTest do
  # What a player's farming messages do to the player (pure): the checks, the costs taken at once and
  # given back by a reject, the tools' patterns, the markets and the church, the loot and the rank.
  use ExUnit.Case, async: true

  alias NetherFarm.{FarmNet, Player, Terrain, Wire}
  alias NetherFarm.Farm.{Balance, Offerings, Play, Stripe}

  defp player do
    {p, _} = Play.join(%Player{id: 7, slot: 3, name: "t"})
    p
  end

  defp ctx(x, y, terrain \\ Terrain.open()), do: %{pos: {x, y}, terrain: terrain, pid: self()}
  defp centre(tx, ty), do: {(tx + 0.5) * 25, (ty + 0.5) * 25}
  defp inv_of(frame), do: FarmNet.inv(binary_part(frame, 3, byte_size(frame) - 3))
  defp loot_of(frame), do: FarmNet.loot(binary_part(frame, 3, byte_size(frame) - 3))
  defp reject(op, r), do: Wire.reject(op, r)
  defp give(p, items), do: %{p | farm: %{p.farm | items: Map.merge(p.farm.items, items)}}
  defp coins(p, n), do: %{p | farm: %{p.farm | coins: n}}
  defp farm(p, fields), do: %{p | farm: struct!(p.farm, fields)}

  defp tiles_of(reqs),
    do:
      for(
        {_, {:farm_act, _, _, req}} <- reqs,
        do: {elem(req, 1), elem(req, 2), elem(req, tuple_size(req) - 1)}
      )

  setup_all do
    Offerings.start()
    :ok
  end

  test "plant: reach 85 units to the tile's centre (32), a seed (36), blocked ground (35), the plot cap (39)" do
    {x, y} = centre(10, 10)

    assert {_, [<<3, 0, 0x88, 0xA2, 32>>], []} =
             Play.act(player(), {:plant, 10, 10, 1}, 1, ctx(x + 85.5, y))

    {p1, [inv], [{_, {:farm_act, {_, 3, 7}, 1, {:plant, 10, 10, 1}}}]} =
      Play.act(player(), {:plant, 10, 10, 1}, 1, ctx(x + 85.0, y))

    # the seed and the plot are taken at once, and INV says so at once
    assert p1.farm.plots == 1 and p1.farm.items == %{17 => 5} and inv == Play.inv_frame(p1)
    assert %{used: 1, items: %{17 => 5}} = inv_of(inv)

    assert {_, [<<3, 0, 0x88, 0xA2, 32>>], []} =
             Play.act(player(), {:plant, -1, 0, 1}, 1, ctx(0.0, 5.0))

    assert {_, [<<3, 0, 0x88, 0xA2, 32>>], []} =
             Play.act(player(), {:plant, 400, 0, 1}, 1, ctx(10_000.0, 5.0))

    # no seed of that crop, or no such crop
    assert {_, [<<3, 0, 0x88, 0xA2, 36>>], []} =
             Play.act(player(), {:plant, 10, 10, 2}, 1, ctx(x, y))

    assert {_, [<<3, 0, 0x88, 0xA2, 36>>], []} =
             Play.act(player(), {:plant, 10, 10, 9}, 1, ctx(x, y))

    assert {_, [<<3, 0, 0x88, 0xA2, 36>>], []} =
             Play.act(player(), {:plant, 10, 10, 0}, 1, ctx(x, y))

    blocked = Terrain.sparse(%{{10, 10} => 0})

    assert {_, [<<3, 0, 0x88, 0xA2, 35>>], []} =
             Play.act(player(), {:plant, 10, 10, 1}, 1, ctx(x, y, blocked))

    assert {_, [_inv], [_]} = Play.act(player(), {:plant, 11, 10, 1}, 1, ctx(x, y, blocked))
    # six plots at rank 0
    p =
      Enum.reduce(0..5, give(player(), %{17 => 10}), fn i, p ->
        {px, py} = centre(10 + i, 10)
        {p, [_inv], [_]} = Play.act(p, {:plant, 10 + i, 10, 1}, 100 + i * 2, ctx(px, py))
        p
      end)

    assert p.farm.plots == 6
    assert {_, [<<3, 0, 0x88, 0xA2, 39>>], []} = Play.act(p, {:plant, 9, 10, 1}, 120, ctx(x, y))
    # the rank raises the cap, and so do bought tiles
    p = farm(p, points: 20)
    assert Play.plot_cap(p.farm) == 9
    assert {_, [_inv], [_]} = Play.act(p, {:plant, 9, 10, 1}, 130, ctx(x, y))
    assert Play.plot_cap(farm(p, bought: 10).farm) == 19
  end

  test "the request goes to the stripe that owns the chunk" do
    {x, y} = centre(79, 80)

    {_, [_inv], [{i, {:farm_act, _, _, _}}]} =
      Play.act(player(), {:plant, 79, 80, 1}, 1, ctx(x, y))

    assert i == Stripe.stripe_of({9, 10})
  end

  test "water and harvest: reach (32) for the named tile; WATER names grace (36 with less than 5)" do
    {x, y} = centre(10, 10)
    p = player()

    assert {_, [<<3, 0, 0x88, 0xA3, 32>>], []} =
             Play.act(p, {:water, 10, 10, false}, 1, ctx(x + 90, y))

    assert {_, [<<3, 0, 0x88, 0xA4, 32>>], []} =
             Play.act(p, {:harvest, 10, 10}, 1, ctx(x + 90, y))

    assert {_, [], [{_, {:farm_act, _, 1, {:water, 10, 10, false, true}}}]} =
             Play.act(p, {:water, 10, 10, false}, 1, ctx(x, y))

    assert {_, [<<3, 0, 0x88, 0xA3, 36>>], []} =
             Play.act(farm(p, grace: 4), {:water, 10, 10, true}, 1, ctx(x, y))

    assert {_, [], [{_, {:farm_act, _, 1, {:harvest, 10, 10, true}}}]} =
             Play.act(p, {:harvest, 10, 10}, 1, ctx(x, y))
  end

  test "a tool's level decides the tiles: that one, a row of 3, 3 x 3, 5 x 5; the named one first, the world's edge clips" do
    {x, y} = centre(10, 10)

    for {level, n} <- [{0, 1}, {1, 3}, {2, 9}, {3, 25}] do
      {_, [], reqs} = Play.act(farm(player(), can: level), {:water, 10, 10, false}, 1, ctx(x, y))
      tiles = tiles_of(reqs)
      assert length(tiles) == n and hd(tiles) == {10, 10, true}
      assert Enum.count(tiles, &elem(&1, 2)) == 1 and length(Enum.uniq(tiles)) == n
      {_, [], reqs} = Play.act(farm(player(), scythe: level), {:harvest, 10, 10}, 1, ctx(x, y))
      assert length(reqs) == n
    end

    {_, [], reqs} = Play.act(farm(player(), can: 1), {:water, 10, 10, false}, 1, ctx(x, y))

    assert tiles_of(reqs) |> Enum.map(&{elem(&1, 0), elem(&1, 1)}) |> Enum.sort() == [
             {9, 10},
             {10, 10},
             {11, 10}
           ]

    # at the corner of the world only the tiles inside it are asked for, and only the first (named) one may reject
    {cx, cy} = centre(0, 0)
    {_, [], reqs} = Play.act(farm(player(), can: 3), {:water, 0, 0, false}, 1, ctx(cx, cy))
    assert length(reqs) == 9
    {cx, cy} = centre(399, 399)
    {_, [], reqs} = Play.act(farm(player(), scythe: 2), {:harvest, 399, 399}, 1, ctx(cx, cy))
    assert length(reqs) == 4
  end

  test "watering with grace takes 5 a tile at once, as many tiles as it holds, in ONE request that walks the pattern in order" do
    {x, y} = centre(10, 10)
    p = farm(player(), can: 2, grace: 23)

    {p1, [inv], [{_, {:farm_act, _, _, {:grace, tiles, 4, 0}}}] = reqs} =
      Play.act(p, {:water, 10, 10, true}, 1, ctx(x, y))

    assert length(reqs) == 1 and p1.farm.grace == 3 and inv_of(inv).grace == 3
    # the named tile first, then the others row by row from the top left
    assert tiles == [
             {10, 10},
             {9, 9},
             {10, 9},
             {11, 9},
             {9, 10},
             {11, 10},
             {9, 11},
             {10, 11},
             {11, 11}
           ]

    assert p1.farm.tool == 2
    # more grace than tiles: only the pattern is paid (a row of 3 holds 15 of 40)
    {p2, _, [{_, {:farm_act, _, _, {:grace, _, 3, 0}}}]} =
      Play.act(farm(player(), can: 1, grace: 40), {:water, 10, 10, true}, 1, ctx(x, y))

    assert p2.farm.grace == 25

    # the end: what the walk did not use is given back (INV), nothing ripened is a reject (38) first
    {p3, [inv]} = Play.on_res(p1, 0xA3, {:grace_end, 2, 2})
    assert p3.farm.grace == 13 and inv_of(inv).grace == 13
    {p4, [rej, _inv]} = Play.on_res(p1, 0xA3, {:grace_end, 4, 0})
    assert p4.farm.grace == 23 and rej == reject(0xA3, 38)
    {p5, []} = Play.on_res(p1, 0xA3, {:grace_end, 0, 4})
    assert p5.farm.grace == 3
    # the can's capacity is never passed
    {p6, _} = Play.on_res(farm(p1, grace: 58), 0xA3, {:grace_end, 4, 1})
    assert p6.farm.grace == 60
    # without grace a skipped tile costs nothing and says nothing
    {p7, _, reqs} = Play.act(farm(player(), can: 1), {:water, 10, 10, false}, 1, ctx(x, y))
    assert p7.farm.grace == 0 and length(reqs) == 3
  end

  test "offering the produce (SELL shop 2) at the church or any market: a point per 5 coins of base value, none for weeds, relics, keys or seeds" do
    {cx, cy} = Balance.church()
    {mx, my} = hd(Balance.markets())
    Offerings.start()   # the castle not whole: the work's crop doesn't count double (the test after this one covers that)
    before = Offerings.total()

    # tick 0 wants crop 1: the double never applies. 10 of crop 3 = 160, 5 of crop 5 = 325, 3 crop 1 = 6, and the rest stays
    p = give(player(), %{0 => 4, 1 => 3, 3 => 10, 5 => 5, 6 => 1, 7 => 1})
    value = 6 + 160 + 325
    points = div(value, Balance.offer_divisor())
    assert Balance.offer_divisor() in 4..8

    for {x, y} <- [{cx, cy}, {mx, my}] do
      {p1, [sold, inv], []} = Play.act(p, {:sell, 2}, 0, ctx(x, y))

      assert %{shop: 2, coins: 0, points: ^points, offered: o} =
               FarmNet.sold(binary_part(sold, 3, byte_size(sold) - 3))

      assert o == Offerings.total() and o >= before + points
      assert p1.farm.points == points and p1.farm.coins == 0
      assert p1.farm.items == %{0 => 4, 6 => 1, 7 => 1, 17 => 6}
      assert %{points: ^points} = inv_of(inv)
      # nothing left to offer: refused as "nothing to sell" (42)
      assert {_, [<<3, 0, 0x88, 0xA5, 42>>], []} = Play.act(p1, {:sell, 2}, 1, ctx(x, y))
    end

    # a basket worth under one point is refused and keeps the crops
    few = give(player(), %{1 => 1, 0 => 9})
    assert {_, [<<3, 0, 0x88, 0xA5, 42>>], []} = Play.act(few, {:sell, 2}, 1, ctx(cx, cy))
    # away from both: 40; shops 0 and 1 are unchanged
    assert {_, [<<3, 0, 0x88, 0xA5, 40>>], []} = Play.act(p, {:sell, 2}, 1, ctx(cx + 500.0, cy))
    assert {_, [<<3, 0, 0x88, 0xA5, 40>>], []} = Play.act(p, {:sell, 4}, 1, ctx(cx, cy))
  end

  test "the limit of 10 a second: a full bucket of 10, then one every 2 ticks" do
    {x, y} = centre(10, 10)
    c = ctx(x, y)

    {p, results} =
      Enum.reduce(1..12, {player(), []}, fn _, {p, acc} ->
        {p, frames, _} = Play.act(p, {:water, 10, 10, false}, 50, c)
        {p, [frames | acc]}
      end)

    assert Enum.take(results, 2) == [[reject(0xA3, 43)], [reject(0xA3, 43)]]
    assert Enum.count(results, &(&1 == [])) == 10
    # one tick later: still nothing; two ticks: one action
    assert {_, [<<_::16, 0x88, 0xA3, 43>>], []} = Play.act(p, {:water, 10, 10, false}, 51, c)
    {p, _, _} = Play.act(p, {:water, 10, 10, false}, 51, c)
    assert {_, [], [_]} = Play.act(p, {:water, 10, 10, false}, 53, c)
    # a minute later the bucket is full again, not more than 10
    {_p, results} =
      Enum.reduce(1..11, {p, []}, fn _, {p, acc} ->
        {p, frames, _} = Play.act(p, {:water, 10, 10, false}, 5000, c)
        {p, [frames | acc]}
      end)

    assert Enum.count(results, &(&1 == [])) == 10
  end

  test "nine markets, one at each altar and 217 west, 110 south of it; the church is in the middle" do
    assert length(Balance.markets()) == 9

    assert {1783.0, 2110.0} in Balance.markets() and {4783.0, 5110.0} in Balance.markets() and
             {7783.0, 8110.0} in Balance.markets()

    assert Balance.church() == {5240.0, 5090.0}
    p = give(player(), %{0 => 1})

    for {mx, my} <- Balance.markets() do
      assert {_, [<<18, 0, 0xA6, 0, 1::32-little, 0::32, _::64>>, _], []} =
               Play.act(p, {:sell, 0}, 1, ctx(mx + 80.0, my))

      assert {_, [<<3, 0, 0x88, 0xA5, 40>>], []} = Play.act(p, {:sell, 0}, 1, ctx(mx + 80.5, my))
    end
  end

  test "sell at a market: weeds 1, the produce of crop c 2/8/16/32/65, double for the crop wanted; SOLD and INV after" do
    {mx, my} = hd(Balance.markets())
    {cx, cy} = Balance.church()
    # market 0 wants crop 1 at tick 0; 3600 crop 2; 7200 crop 1 (see Balance's list)
    assert [Balance.wanted(0, 0), Balance.wanted(3600, 0), Balance.wanted(7200, 0), Balance.wanted(72_000, 0)] ==
             [1, 2, 1, 1]

    p = give(player(), %{0 => 3, 1 => 2, 2 => 1, 3 => 1, 4 => 1, 5 => 1, 6 => 1, 7 => 1})
    assert {_, [<<3, 0, 0x88, 0xA5, 40>>], []} = Play.act(p, {:sell, 4}, 1, ctx(mx, my))
    assert {_, [<<3, 0, 0x88, 0xA5, 40>>], []} = Play.act(p, {:sell, 1}, 1, ctx(mx, my))
    assert {_, [<<3, 0, 0x88, 0xA5, 40>>], []} = Play.act(p, {:sell, 0}, 1, ctx(cx, cy))
    {p1, [sold, inv], []} = Play.act(p, {:sell, 0}, 1, ctx(mx, my))
    plain = 3 * 1 + 2 * 2 * 2 + 8 + 16 + 32 + 65

    assert FarmNet.sold(binary_part(sold, 3, byte_size(sold) - 3)) == %{
             shop: 0,
             coins: plain,
             points: 0,
             offered: Offerings.total()
           }

    assert p1.farm.coins == plain and p1.farm.items == %{6 => 1, 7 => 1, 17 => 6}
    assert inv_of(inv).coins == plain
    # crop 2 is wanted in the second period
    {p2, [sold, _], []} = Play.act(p, {:sell, 0}, 3600, ctx(mx, my))
    assert p2.farm.coins == 3 + 2 * 2 + 16 + 16 + 32 + 65 and sold != nil
    assert {_, [<<3, 0, 0x88, 0xA5, 42>>], []} = Play.act(p1, {:sell, 0}, 3, ctx(mx, my))
  end

  test "each market wants its own crop: market i at period k is the list's entry (k + 7 i) mod 20, the client's table is the same" do
    assert Balance.want_stride() == 7 and Balance.want_ticks() == 3600
    # k = 0, 1, 2, 3 over the nine markets
    assert for(k <- 0..3, do: for(i <- 0..8, do: Balance.wanted(k * 3600, i))) ==
             [[1, 2, 4, 2, 3, 2, 1, 1, 1], [2, 3, 2, 1, 1, 1, 3, 5, 5], [1, 1, 1, 3, 5, 5, 2, 2, 3], [3, 5, 5, 2, 2, 3, 1, 1, 2]]

    # a period lasts 3600 ticks, and at any time at least four crops are wanted somewhere
    assert Balance.wanted(3599, 4) == Balance.wanted(0, 4) and Balance.wanted(3600 * 20, 4) == Balance.wanted(0, 4)
    for k <- 0..19, do: assert(length(Enum.uniq(for i <- 0..8, do: Balance.wanted(k * 3600, i))) >= 4)
    # the client's list and stride (web/farm.js) are the same
    js = File.read!(Path.expand("../web/farm.js", __DIR__))
    [_, list] = Regex.run(~r/export const WANTS = \[([\d, ]+)\]/, js)
    assert Enum.map(String.split(list, ", "), &String.to_integer/1) == Balance.wants()
    assert [Balance.want_stride()] == for([_, n] <- Regex.scan(~r/export const WANT_STRIDE = (\d+)/, js), do: String.to_integer(n))
    assert [Balance.porter_divisor()] == for([_, n] <- Regex.scan(~r/export const PORTER_DIVISOR = (\d+)/, js), do: String.to_integer(n))
  end

  test "the double price is the market's own: each market doubles the crop it wants at that tick" do
    markets = Balance.markets()
    bag = give(player(), %{1 => 1, 2 => 1, 3 => 1, 4 => 1, 5 => 1})

    for tick <- [1, 3600, 7200, 10_800], {{mx, my}, i} <- Enum.with_index(markets) do
      want = Balance.wanted(tick, i)
      {p1, [_, _], []} = Play.act(bag, {:sell, 0}, tick, ctx(mx, my))
      assert p1.farm.coins == 2 + 8 + 16 + 32 + 65 + Balance.sell_price(want)
    end
  end

  test "a porter: SELL shop 3 takes the produce of crops 1..5 anywhere for half, rounded down; never doubled; the weeds stay" do
    bag = give(player(), %{0 => 3, 1 => 2, 2 => 1, 5 => 3, 6 => 1})
    # far from any market and the church, at a tick where crop 1 is wanted by market 0 (and crop 2 by others)
    for tick <- [1, 3600, 7200] do
      {p1, [sold, inv], []} = Play.act(bag, {:sell, 3}, tick, ctx(1234.0, 4321.0))
      coins = div(2 * 2 + 8 + 3 * 65, 2)
      assert coins == 103

      assert FarmNet.sold(binary_part(sold, 3, byte_size(sold) - 3)) == %{shop: 3, coins: coins, points: 0, offered: Offerings.total()}
      assert p1.farm.coins == coins and p1.farm.items == %{0 => 3, 6 => 1, 17 => 6}
      assert p1.farm.points == 0 and inv_of(inv).coins == coins
    end

    # at a market that wants crop 1 the sale there pays double, the porter's half of the base price is not
    {mx, my} = hd(Balance.markets())
    {_, [_, _], []} = Play.act(bag, {:sell, 3}, 1, ctx(mx, my))
    {at_market, _, []} = Play.act(bag, {:sell, 0}, 1, ctx(mx, my))
    {porter, _, []} = Play.act(bag, {:sell, 3}, 1, ctx(mx, my))
    assert at_market.farm.coins == 3 + 2 * 2 * 2 + 8 + 3 * 65 and porter.farm.coins == 103
  end

  test "relics and keys (SELL shop 1) are taken at the church only; a market, or anywhere else, is too far (40)" do
    {cx, cy} = Balance.church()
    {mx, my} = hd(Balance.markets())
    bag = give(player(), %{0 => 3, 1 => 2, 6 => 2, 7 => 1})
    points = 2 * 60 + 150

    {p1, [sold, _inv], []} = Play.act(bag, {:sell, 1}, 2, ctx(cx, cy))
    assert %{shop: 1, coins: 0, points: ^points} = FarmNet.sold(binary_part(sold, 3, byte_size(sold) - 3))
    assert p1.farm.points == points and p1.farm.items == %{0 => 3, 1 => 2, 17 => 6}

    assert {_, [<<3, 0, 0x88, 0xA5, 40>>], []} = Play.act(bag, {:sell, 1}, 2, ctx(mx, my))
    assert {_, [<<3, 0, 0x88, 0xA5, 40>>], []} = Play.act(bag, {:sell, 1}, 2, ctx(1234.0, 4321.0))
    # a market's own sale shop 0 leaves relics and keys in the bag
    {p2, _, []} = Play.act(bag, {:sell, 0}, 2, ctx(mx, my))
    assert p2.farm.items[6] == 2 and p2.farm.items[7] == 1
  end

  test "the work in hand's crop counts double in a basket, but only once the castle is whole" do
    {mx, my} = hd(Balance.markets())
    pos = ctx(mx, my)
    # 4 of crop 2 (8 coins each), 4 of crop 1 (2), 2 of crop 3 (16): 32 + 8 + 32 = 72 coins, 18 points at a divisor of 4
    bag = give(player(), %{1 => 4, 2 => 4, 3 => 2})
    base = div(72, Balance.offer_divisor())

    Offerings.start()
    assert Balance.restoration_stage(Offerings.total()) < 8
    {p0, [sold0, _], []} = Play.act(bag, {:sell, 2}, 0, pos)
    assert %{points: ^base} = FarmNet.sold(binary_part(sold0, 3, byte_size(sold0) - 3))
    assert p0.farm.points == base

    # the castle is whole (60,000) and no work is done: work 1 mends the ferry's boat, which asks for crop 2
    assert Balance.work_crop(0) == 2 and Balance.work_crops() |> length() == 9 and Enum.all?(Balance.work_crops(), &(&1 in 1..5))
    Offerings.add(60_000 - Offerings.total())
    assert Balance.restoration_stage(Offerings.total()) == 8 and Balance.work_crop_at(Offerings.total()) == 2
    {p1, [sold1, _], []} = Play.act(bag, {:sell, 2}, 0, pos)
    double = div(72 + 32, Balance.offer_divisor())
    assert %{points: ^double} = FarmNet.sold(binary_part(sold1, 3, byte_size(sold1) - 3))
    assert p1.farm.points == double and double > base

    # the other crops don't double, a bag without the work's crop is as before, and the church counts the same
    {cx, cy} = Balance.church()
    {p2, _, []} = Play.act(give(player(), %{1 => 4, 3 => 2}), {:sell, 2}, 0, ctx(cx, cy))
    assert p2.farm.points == div(40, Balance.offer_divisor())
    {p3, _, []} = Play.act(bag, {:sell, 2}, 0, ctx(cx, cy))
    assert p3.farm.points == double

    # selling for coins (shop 0) and the porter (shop 3) never double it; relics and keys are not crops
    {c0, _, []} = Play.act(bag, {:sell, 0}, 0, pos)
    assert c0.farm.coins == 4 * 2 * 2 + 4 * 8 + 2 * 16   # market 0 wants crop 1 at tick 0: its own double, not the work's
    {c3, _, []} = Play.act(bag, {:sell, 3}, 0, pos)
    assert c3.farm.coins == div(72, Balance.porter_divisor())

    # the work is the next landmark's once a work's points more are offered
    Offerings.add(Balance.work_points())
    assert Balance.work_crop_at(Offerings.total()) == Balance.work_crop(1)
    Offerings.start()
  end

  test "a porter refuses an empty bag (42): weeds, relics, keys and seeds are not produce" do
    pos = ctx(1234.0, 4321.0)
    assert {_, [<<3, 0, 0x88, 0xA5, 42>>], []} = Play.act(player(), {:sell, 3}, 1, pos)
    assert {_, [<<3, 0, 0x88, 0xA5, 42>>], []} = Play.act(give(player(), %{0 => 5, 6 => 1, 7 => 1}), {:sell, 3}, 1, pos)
    assert {_, [<<3, 0, 0x88, 0xA5, 40>>], []} = Play.act(give(player(), %{1 => 1}), {:sell, 4}, 1, pos)
  end

  test "sell at the church: a relic is 60 rank points, a key 150; the total offered by everyone moves; nothing else is bought" do
    {cx, cy} = Balance.church()
    before = Offerings.total()
    p = give(player(), %{0 => 3, 1 => 2, 6 => 2, 7 => 1})
    {p1, [sold, inv], []} = Play.act(p, {:sell, 1}, 2, ctx(cx, cy))
    points = 2 * 60 + 150

    %{shop: 1, coins: 0, points: ^points, offered: offered} =
      FarmNet.sold(binary_part(sold, 3, byte_size(sold) - 3))

    assert offered >= before + points and offered == Offerings.total()
    assert p1.farm.points == points and p1.farm.items == %{0 => 3, 1 => 2, 17 => 6}
    assert %{points: ^points, rank: 3, next: 350} = inv_of(inv)
    assert Play.flags_base(p1) == 3 * 2
    assert {_, [<<3, 0, 0x88, 0xA5, 42>>], []} = Play.act(p1, {:sell, 1}, 3, ctx(cx, cy))
    # a second player adds to the same total
    {_, [sold, _], []} = Play.act(give(player(), %{6 => 1}), {:sell, 1}, 4, ctx(cx, cy))
    assert %{offered: o2} = FarmNet.sold(binary_part(sold, 3, byte_size(sold) - 3))
    assert o2 >= offered + 60
  end

  test "buy: seeds (36 no such crop, 41 coins), tools (36 at the top), plot tiles (39 past the limit), 40 away from a market" do
    {mx, my} = hd(Balance.markets())
    c = ctx(mx, my)
    p = coins(player(), 10)

    assert {_, [<<3, 0, 0x88, 0xA6, 40>>], []} =
             Play.act(p, {:buy, 0, 1, 1}, 1, ctx(mx + 100, my))

    assert {_, [<<3, 0, 0x88, 0xA6, 36>>], []} = Play.act(p, {:buy, 0, 9, 1}, 1, c)
    assert {_, [<<3, 0, 0x88, 0xA6, 36>>], []} = Play.act(p, {:buy, 0, 0, 1}, 1, c)
    assert {_, [<<3, 0, 0x88, 0xA6, 41>>], []} = Play.act(p, {:buy, 0, 3, 1}, 1, c)
    {p1, [inv], []} = Play.act(p, {:buy, 0, 2, 1}, 1, c)
    assert p1.farm.coins == 3 and p1.farm.items[18] == 1
    assert inv_of(inv).items[18] == 1
    # count 0 does nothing
    assert {_, [], []} = Play.act(p, {:buy, 0, 2, 0}, 1, c)
    # tools: the scythe (0) and the can (2), a level a time, at their prices
    rich = coins(player(), 20_000)
    {r, [_], []} = Play.act(rich, {:buy, 1, 0, 1}, 1, c)
    assert r.farm.scythe == 1 and r.farm.coins == 20_000 - 200
    {r, [_], []} = Play.act(r, {:buy, 1, 2, 1}, 2, c)
    {r, [_], []} = Play.act(r, {:buy, 1, 2, 1}, 3, c)
    {r, [_], []} = Play.act(r, {:buy, 1, 2, 1}, 4, c)
    assert r.farm.can == 3 and r.farm.coins == 20_000 - 200 - 150 - 600 - 2400
    {r, [_], []} = Play.act(r, {:buy, 1, 0, 1}, 5, c)
    {r, [_], []} = Play.act(r, {:buy, 1, 0, 1}, 6, c)
    assert r.farm.scythe == 3 and r.farm.coins == 20_000 - 200 - 800 - 3200 - 150 - 600 - 2400
    assert {_, [<<3, 0, 0x88, 0xA6, 36>>], []} = Play.act(r, {:buy, 1, 2, 1}, 7, c)
    assert {_, [<<3, 0, 0x88, 0xA6, 36>>], []} = Play.act(r, {:buy, 1, 0, 1}, 7, c)
    assert {_, [<<3, 0, 0x88, 0xA6, 36>>], []} = Play.act(r, {:buy, 1, 1, 1}, 7, c)

    assert {_, [<<3, 0, 0x88, 0xA6, 41>>], []} =
             Play.act(coins(player(), 199), {:buy, 1, 0, 1}, 7, c)

    # plot tiles: the n-th costs 30 + 10n, 64 at most
    {r, [_], []} = Play.act(rich, {:buy, 2, 0, 5}, 1, c)

    assert r.farm.bought == 5 and r.farm.coins == 20_000 - (40 + 50 + 60 + 70 + 80) and
             Play.plot_cap(r.farm) == 11

    {r, [_], []} = Play.act(farm(rich, bought: 59, coins: 100_000), {:buy, 2, 0, 5}, 2, c)
    assert r.farm.bought == 64 and Play.plot_cap(r.farm) == 70
    assert {_, [<<3, 0, 0x88, 0xA6, 39>>], []} = Play.act(r, {:buy, 2, 0, 1}, 3, c)

    assert {_, [<<3, 0, 0x88, 0xA6, 41>>], []} =
             Play.act(coins(player(), 39), {:buy, 2, 0, 1}, 1, c)
  end

  test "a reject from the stripe gives the cost back: the seed and plot of a plant" do
    {x, y} = centre(10, 10)
    {p, [_inv], _} = Play.act(player(), {:plant, 10, 10, 1}, 3, ctx(x, y))
    assert p.farm.items == %{17 => 5} and p.farm.plots == 1
    {p, [rej, inv]} = Play.on_res(p, 0xA2, {:reject, 35, {:plant, 10, 10, 1}})
    assert rej == reject(0xA2, 35) and p.farm.items == %{17 => 6} and p.farm.plots == 0
    assert inv_of(inv).used == 0
    # a reject of a harvest or of plain water costs nothing: one frame
    assert {^p, [<<3, 0, 0x88, 0xA4, 33>>]} =
             Play.on_res(p, 0xA4, {:reject, 33, {:harvest, 1, 1, true}})

    assert {^p, [<<3, 0, 0x88, 0xA3, 38>>]} =
             Play.on_res(p, 0xA3, {:reject, 38, {:water, 1, 1, false, true}})
  end

  test "a harvest: 5 items (8 blessed), a seed back for crop 1 only, the crop's rank points; INV with the plot given back" do
    p = farm(player(), plots: 3, items: %{})
    {p, [loot, inv]} = Play.on_res(p, 0xA4, {:harvested, 4, false})
    assert loot_of(loot) == {0, [{4, 5}], 8, 0}
    i = inv_of(inv)
    assert i.used == 2 and i.items == %{4 => 5} and i.points == 8 and i.rank == 0
    {p, [loot, _]} = Play.on_res(p, 0xA4, {:harvested, 1, true})
    assert loot_of(loot) == {0, [{1, 8}, {17, 1}], 2, 0}
    assert p.farm.items == %{1 => 8, 4 => 5, 17 => 1} and p.farm.points == 10
    # points per crop 2/3/5/8/12, and the rank when they add up
    assert for(c <- 1..5, do: Balance.harvest_points(c)) == [2, 3, 5, 8, 12]
    {p, [_, inv]} = Play.on_res(farm(p, points: 18), 0xA4, {:harvested, 1, false})
    assert inv_of(inv).rank == 1 and Play.flags_base(p) == 2
  end

  test "a helper: a seed of that crop and 3 points; INV only when the rank changes" do
    p = player()
    {p1, [loot]} = Play.on_res(p, 0xA3, {:helped, 3})
    assert loot_of(loot) == {0, [{19, 1}], 3, 0}
    assert p1.farm.items == %{17 => 6, 19 => 1} and p1.farm.points == 3
    {p2, [_, inv]} = Play.on_res(farm(p, points: 18), 0xA3, {:helped, 3})
    assert inv_of(inv).rank == 1 and p2.farm.points == 21
  end

  test "ranks: the thresholds, the plots by rank, the bits of the flags byte" do
    assert for(
             pts <- [
               0,
               19,
               20,
               59,
               60,
               149,
               150,
               349,
               350,
               799,
               800,
               1799,
               1800,
               3999,
               4000,
               99_999
             ],
             do: Balance.rank_of(pts)
           ) ==
             [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7]

    assert for(r <- 0..7, do: Balance.plot_cap(r)) == [6, 9, 12, 16, 20, 25, 30, 36]
    assert for(r <- 0..7, do: Balance.points_next(r)) == [20, 60, 150, 350, 800, 1800, 4000, 4000]
    # rank in bits 1-3, tool in bits 4-5: at most 7 * 2 + 2 * 16, under the native code's 0x3E
    assert Play.flags_base(farm(player(), points: 4000, tool: 2)) == 7 * 2 + 2 * 16
    assert Play.flags_base(farm(player(), points: 4000, tool: 2)) <= 0x3E
  end

  test "the crowd's share of the castle: a point for every 25 swings inside the Blessing, at most 10 a minute since the start" do
    per = Balance.crowd_swings_per_point()
    assert Balance.crowd_points(per - 1, 600) == 0
    assert Balance.crowd_points(per * 7, 600) == 7
    assert Balance.crowd_points(per * 1000, 600) == 10 * Balance.crowd_points_per_minute()
    assert {per, Balance.crowd_points_per_minute()} == {100, 2}
    assert Balance.crowd_points(per * 1000, 0) == 0

    # only swings inside the Blessing are counted, and an offering's answer carries the crowd's points too
    p = %{player() | last_outcome: 0}
    s0 = Offerings.swings()
    for _ <- 1..3, do: Play.after_use(p, 1, 100, true)
    for _ <- 1..3, do: Play.after_use(p, 1, 100, false)
    assert Offerings.swings() == s0 + 3
    assert Offerings.add(3) == Offerings.total()
  end

  test "a USE: one item by tier; points and grace only in the Blessing; INV only when the rank changes" do
    for {tier, items} <- [{0, [0]}, {1, [17, 18]}, {2, [19, 20]}, {3, [21]}, {4, [6]}, {5, [7]}] do
      p = %{player() | last_outcome: tier}
      {p1, [loot]} = Play.after_use(p, 5, 100, false)
      assert {5, [{item, 1}], 0, 0} = loot_of(loot)

      assert item in items and p1.farm.points == 0 and p1.farm.grace == 0 and
               p1.farm.swing_until == 120
    end

    p = %{player() | last_outcome: 3}
    {p2, [loot]} = Play.after_use(p, 5, 100, true)
    assert loot_of(loot) == {5, [{21, 1}], 2, 1}
    assert p2.farm.points == 2 and p2.farm.grace == 1
    # the can's capacity (30, 45, 60, 90) caps the grace; the points are still earned
    {p3, [loot]} = Play.after_use(farm(p, grace: 30), 5, 100, true)
    assert loot_of(loot) == {5, [{21, 1}], 2, 0} and p3.farm.grace == 30 and p3.farm.points == 2
    {p4, [loot]} = Play.after_use(farm(p, grace: 30, can: 1), 5, 100, true)
    assert loot_of(loot) == {5, [{21, 1}], 2, 1} and p4.farm.grace == 31
    assert for(c <- 0..3, do: Balance.grace_cap(c)) == [30, 45, 60, 90]
    # the rank change is told with INV
    {p5, [_loot, inv]} = Play.after_use(farm(p, points: 19), 5, 100, true)
    assert inv_of(inv).rank == 1 and Play.flags_base(p5) == 2
  end

  test "a swing costs one LOOT of 14 bytes on the wire, and no INV" do
    {_p, frames} =
      Play.after_use(
        %{give(player(), %{0 => 40, 19 => 3, 6 => 1}) | last_outcome: 0},
        1,
        10,
        true
      )

    assert [loot] = frames
    assert byte_size(loot) == 2 + 1 + 4 + 1 + 3 + 3
  end

  test "a tile of the player freed by rot gives its plot back" do
    p = %{player() | farm: %{player().farm | plots: 2}}
    {p, [inv]} = Play.on_freed(p)
    assert p.farm.plots == 1 and inv_of(inv).used == 1
    assert {%{farm: %{plots: 0}}, _} = Play.on_freed(%{p | farm: %{p.farm | plots: 0}})
  end

  test "the tool in hand follows the last action, and the flags byte says so" do
    {x, y} = centre(10, 10)
    p = player()
    assert Play.flags_base(p) == 0
    {p, _, _} = Play.act(p, {:plant, 10, 10, 1}, 1, ctx(x, y))
    assert Play.flags_base(p) == 1 * 16
    {p, _, _} = Play.act(p, {:water, 10, 10, false}, 3, ctx(x, y))
    assert Play.flags_base(p) == 2 * 16
    {p, _, _} = Play.act(p, {:harvest, 10, 10}, 5, ctx(x, y))
    assert Play.flags_base(p) == 0
  end

  test "a new player's state is the one shared literal: nothing is copied until it acts" do
    {a, _} = Play.join(%Player{id: 1})
    {b, _} = Play.join(%Player{id: 2})
    # the same term in memory: 0 words of its own
    assert :erts_debug.size([a.farm, b.farm]) == :erts_debug.size(a.farm) + 4
    assert map_size(Map.from_struct(a.farm)) == 13
  end

  test "the land's stages: eight steps, the client's table (web/game.js RESTORATION) is the same" do
    assert Balance.restoration_steps() == [40, 150, 500, 1500, 4000, 10_000, 25_000, 60_000]

    assert for(t <- [0, 39, 40, 149, 150, 59_999, 60_000, 600_000], do: Balance.restoration_stage(t)) ==
             [0, 0, 1, 1, 2, 7, 8, 8]

    # after the eighth step: a work of 3,000 points at a time, the landmarks of the nine hamlets in turn
    cases = [{59_999, 0, 0}, {60_000, 0, 0}, {62_999, 0, 0}, {63_000, 1, 1}, {65_999, 1, 1}, {66_000, 2, 2}, {60_000 + 9 * 3000, 9, 0}, {171_000, 37, 1}]
    assert for({t, _, _} <- cases, do: {Balance.restoration_works(t), Balance.restoration_landmark(t)}) ==
             for({_, w, l} <- cases, do: {w, l})
    assert Balance.offer_points(7) == 150 and Balance.offer_points(6) == 60
  end
end
