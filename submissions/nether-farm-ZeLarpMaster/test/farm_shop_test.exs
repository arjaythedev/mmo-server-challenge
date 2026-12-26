defmodule NetherFarm.FarmShopTest do
  # BUY kinds 1 and 2, SELL at the church and the farm on a terrain map, over UDP against real shards.
  # every receive mode of the shards (FarmNet.modes/0): the fallback gen_udp active, the shipped drain, the drain with rxc
  use ExUnit.Case, async: false, parameterize: NetherFarm.FarmNet.modes()

  alias NetherFarm.{FarmNet, Terrain, Wire}
  alias NetherFarm.Farm.{Balance, Chunks}

  defp find_all(log, op), do: for({o, p} <- log, o == op, do: p)
  defp rejects(log), do: for({0x88, <<op, reason>>} <- log, do: {op, reason})
  defp last_inv(log), do: log |> find_all(0xA1) |> List.last() |> FarmNet.inv()
  defp at(tx, ty), do: {(tx + 0.5) * 25, (ty + 0.5) * 25}

  defp go(w, shard, name, {x, y}) do
    c = FarmNet.connect(w, shard, name)
    FarmNet.teleport(c, x, y)
    FarmNet.tick(w, 2)
    FarmNet.clear(c)
  end

  # say the frames, run a few ticks, return the client (log holds only what came after)
  defp do_it(w, c, frames) do
    c = Enum.reduce(frames, FarmNet.clear(c), fn f, c -> FarmNet.act(c, f) end)
    FarmNet.run(w, c, 3) |> hd()
  end

  describe "the markets and the church" do
    setup %{mode: mode} do
      {:ok, world: FarmNet.start_world(hotspot: {9000.0, 9000.0}, mode: mode)}
    end

    test "BUY kind 1: a tool goes one level up for its price, up to the maximum", %{world: w} do
      c = go(w, 0, "smith", hd(Balance.markets()))
      FarmNet.set_farm(c, fn f -> %{f | coins: 1200} end)

      c = do_it(w, c, [Wire.buy_frame(1, 0, 1)])
      assert FarmNet.farm_of(c).scythe == 1 and FarmNet.farm_of(c).coins == 1000
      assert last_inv(c.log).coins == 1000 and last_inv(c.log).scythe == 1

      c = do_it(w, c, [Wire.buy_frame(1, 0, 1)])
      assert FarmNet.farm_of(c).scythe == 2 and FarmNet.farm_of(c).coins == 200

      # the can is the tool 2 and does not touch the scythe
      c = do_it(w, c, [Wire.buy_frame(1, 2, 1)])
      assert FarmNet.farm_of(c).can == 1 and FarmNet.farm_of(c).scythe == 2 and FarmNet.farm_of(c).coins == 50
      c = do_it(w, c, [Wire.buy_frame(1, 2, 1)])
      assert rejects(c.log) == [{0xA6, 41}]

      FarmNet.set_farm(c, fn f -> %{f | coins: 200, scythe: 3} end)
      c = do_it(w, c, [Wire.buy_frame(1, 0, 1), Wire.buy_frame(1, 1, 1)])
      # the scythe is at its maximum, tool 1 (the seeds) is not for sale
      assert rejects(c.log) == [{0xA6, 36}, {0xA6, 36}]
    end

    test "BUY kind 2: plot tiles raise the cap, the n-th costs 30 + 10n, at most 64", %{world: w} do
      c = go(w, 1, "landlord", Balance.markets() |> Enum.at(4))
      FarmNet.set_farm(c, fn f -> %{f | coins: 310} end)

      c = do_it(w, c, [Wire.buy_frame(2, 0, 5)])
      assert FarmNet.farm_of(c).bought == 5 and FarmNet.farm_of(c).coins == 10
      inv = last_inv(c.log)
      assert inv.cap == 6 + 5 and inv.coins == 10

      c = do_it(w, c, [Wire.buy_frame(2, 0, 1)])
      assert rejects(c.log) == [{0xA6, 41}]

      FarmNet.set_farm(c, fn f -> %{f | coins: 100_000, bought: 60} end)
      c = do_it(w, c, [Wire.buy_frame(2, 0, 5), Wire.buy_frame(2, 0, 4)])
      assert rejects(c.log) == [{0xA6, 39}]
      assert FarmNet.farm_of(c).bought == 64 and FarmNet.farm_of(c).coins == 100_000 - (640 + 650 + 660 + 670)
      assert last_inv(c.log).cap == 6 + 64
    end

    test "BUY away from every market is refused (40), a count of 0 is a no-op", %{world: w} do
      c = go(w, 2, "far", Balance.church())
      FarmNet.set_farm(c, fn f -> %{f | coins: 1000} end)
      {mx, my} = hd(Balance.markets())
      FarmNet.teleport(c, mx + 200, my)
      FarmNet.tick(w, 2)
      c = do_it(w, c, [Wire.buy_frame(2, 0, 1), Wire.buy_frame(1, 0, 1), Wire.buy_frame(0, 1, 1)])
      assert rejects(c.log) == [{0xA6, 40}, {0xA6, 40}, {0xA6, 40}]
      assert FarmNet.farm_of(c).coins == 1000
      FarmNet.teleport(c, mx, my)
      FarmNet.tick(w, 2)
      c = do_it(w, c, [Wire.buy_frame(0, 2, 0)])
      assert rejects(c.log) == [] and find_all(c.log, 0xA1) == []
    end

    test "SELL at the church takes relics and keys for rank points; the market pays coins for the rest", %{world: w} do
      c = go(w, 3, "priest", Balance.church())

      FarmNet.set_farm(c, fn f -> %{f | items: %{0 => 3, 6 => 2, 7 => 1}} end)
      c = do_it(w, c, [Wire.sell_frame(1)])
      assert [<<1, 0::32, 270::32-little, 270::64-little>>] = find_all(c.log, 0xA6)
      assert FarmNet.farm_of(c).items == %{0 => 3} and FarmNet.farm_of(c).points == 270
      assert last_inv(c.log).rank == 3 and last_inv(c.log).coins == 0
      # the rank is in the flags byte for everyone
      c = FarmNet.drain(c)
      assert for({0x87, p} <- c.log, do: FarmNet.tick_end(p).flags) |> List.last() |> Bitwise.band(0b1110) == 3 * 2

      # nothing left that the church buys: REJECT 42; the market is too far (40)
      c = do_it(w, c, [Wire.sell_frame(1), Wire.sell_frame(0)])
      assert rejects(c.log) == [{0xA5, 42}, {0xA5, 40}]

      # at a market: the weeds, and not at the church's counter
      {mx, my} = Balance.markets() |> Enum.at(8)
      FarmNet.teleport(c, mx, my)
      FarmNet.tick(w, 2)
      c = do_it(w, c, [Wire.sell_frame(0), Wire.sell_frame(1)])
      assert find_all(c.log, 0xA6) == [<<0, 3::32-little, 0::32, 270::64-little>>]
      assert rejects(c.log) == [{0xA5, 40}]
      assert FarmNet.farm_of(c).coins == 3 and FarmNet.farm_of(c).items == %{}
    end
  end

  describe "the farm on a terrain map" do
    # a 400 x 400 map, everything free except the cells in `blocked`
    defp map(blocked) do
      text =
        for r <- 0..399, into: [] do
          for c <- 0..399, into: "", do: if({c, r} in blocked, do: "0", else: "1")
        end
        |> Enum.join("\n")

      assert {:ok, t} = Terrain.parse(text <> "\n")
      t
    end

    test "a blocked cell cannot be planted: REJECT 35, nothing is taken; its neighbours can",
         %{mode: mode} do
      blocked = [{81, 80}, {80, 81}]
      w = FarmNet.start_world(hotspot: {9000.0, 9000.0}, terrain: map(blocked), mode: mode)
      c = go(w, 0, "digger", at(80, 80))

      c =
        do_it(w, c, [
          Wire.plant_frame(81, 80, 1),
          Wire.plant_frame(80, 81, 1),
          Wire.plant_frame(80, 80, 1),
          Wire.plant_frame(79, 80, 1)
        ])

      assert rejects(c.log) == [{0xA2, 35}, {0xA2, 35}]
      assert FarmNet.farm_of(c).plots == 2 and FarmNet.farm_of(c).items == %{17 => 4}
      # the two that worked are in the stripe's chunk, the blocked ones are not
      FarmNet.tick(w, 4)
      owner = fn tx, ty ->
        ck = Chunks.chunk_of(tx, ty)
        chunks = :sys.get_state(NetherFarm.Farm.Stripe.name(NetherFarm.Farm.Stripe.stripe_of(ck))).chunks
        case Chunks.tile(chunks, tx, ty) do
          nil -> nil
          t -> t.owner
        end
      end

      assert owner.(80, 80) == c.id and owner.(79, 80) == c.id
      assert owner.(81, 80) == nil and owner.(80, 81) == nil
    end
  end

  describe "rank points over UDP" do
    test "a USE gives a point and grace only while standing in the Blessing", %{mode: mode} do
      w = FarmNet.start_world(hotspot: {9000.0, 9000.0}, mode: mode)
      out = go(w, 0, "outside", at(80, 80))
      inn = go(w, 1, "inside", {9000.0, 9000.0})
      [out, inn] =
        for c <- [out, inn], do: FarmNet.act(c, Wire.use_frame(1))

      [out, inn] = FarmNet.run(w, [out, inn], 4)
      assert find_all(out.log, 0xA5) != [] and find_all(inn.log, 0xA5) != []
      assert FarmNet.farm_of(out).points == 0 and FarmNet.farm_of(out).grace == 0
      assert FarmNet.farm_of(inn).points == 2 and FarmNet.farm_of(inn).grace == 1
    end

    test "a harvest gives the crop's points wherever it is", %{mode: mode} do
      w = FarmNet.start_world(hotspot: {9000.0, 9000.0}, mode: mode)
      Balance.set_time_scale(100)
      on_exit(fn -> Balance.set_time_scale(1000) end)
      out = go(w, 0, "outside", at(80, 80))
      inn = go(w, 1, "inside", at(360, 360))

      [out, inn] =
        for {c, {tx, ty}} <- [{out, {80, 80}}, {inn, {360, 360}}] do
          FarmNet.act(c, Wire.plant_frame(tx, ty, 1))
        end

      [out, inn] = FarmNet.run(w, [out, inn], 3 * Balance.stage_ticks(1) + 20)
      [out, inn] =
        for {c, {tx, ty}} <- [{out, {80, 80}}, {inn, {360, 360}}], do: FarmNet.act(c, Wire.harvest_frame(tx, ty))

      [out, inn] = FarmNet.run(w, [out, inn], 4)
      assert find_all(out.log, 0xA5) != [] and find_all(inn.log, 0xA5) != []
      assert FarmNet.farm_of(out).points == 2 and FarmNet.farm_of(inn).points == 2
    end
  end
end
