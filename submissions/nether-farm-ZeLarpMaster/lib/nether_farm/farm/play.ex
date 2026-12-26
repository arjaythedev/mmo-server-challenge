defmodule NetherFarm.Farm.Play do
  @moduledoc """
  What a player's farming messages do to the player: pure, like `NetherFarm.Player`. Every function takes
  the player (its `farm` field is a `NetherFarm.Farm.Play.State`) and returns the new player plus the
  reliable frames to answer with, oldest first, plus, for a request that needs a tile, the messages for
  the stripe that owns it (`[{stripe_index, message}]`).

  The checks that need only the player (reach, rate, plot cap, seeds, coins, markets, terrain) are made here,
  in the shard, and what they cost is taken at once (a plot, a seed): the stripe answers only a reject (the
  cost is given back, see `on_res/4`) or a harvest. So a shard never waits for a stripe.
  """

  alias NetherFarm.{Player, Terrain, Wire}
  alias NetherFarm.Farm.{Balance, Chunks, Offerings, Stripe}

  @tile 25.0
  @world_tiles 400

  defmodule State do
    @moduledoc false
    # points: rank points (the rank is computed from them); grace: what the can holds;
    # tool in hand, from the last action: 0 scythe, 1 seeds, 2 can
    defstruct coins: 0,
              items: %{},
              points: 0,
              bought: 0,
              scythe: 0,
              can: 0,
              grace: 0,
              plots: 0,
              # true from the first plant on: a player who farms (bots never do), for the rare finds' news
              planted: false,
              tool: 0,
              swing_until: 0,
              rate_tick: 0,
              rate_tokens: 20
  end

  @plant 0xA2
  @water 0xA3
  @harvest 0xA4
  @sell 0xA5
  @buy 0xA6

  # ------------------------------------------------------------------ join

  @doc "A player joining: its farm state, and FARM_INFO then INV (oldest first)."
  # every new player starts from the same State, built once at compile time: a literal is shared by all the
  # players of a shard, not copied onto its heap (a third of a session) until its owner acts
  @fresh State.__struct__(items: Map.new(Balance.starter_seeds(), fn {crop, n} -> {Balance.seed_item(crop), n} end))

  def join(%Player{} = p) do
    p = %{p | farm: @fresh}
    NetherFarm.Chat.where(p)
    {p, [Wire.farm_info(2, Offerings.total()), inv_frame(p)]}
  end

  def rank(%State{points: points}), do: Balance.rank_of(points)
  def plot_cap(%State{bought: b} = f), do: Balance.plot_cap(rank(f)) + b

  @doc "The player's INV frame."
  def inv_frame(%Player{farm: f}) do
    rank = rank(f)
    Wire.inv(f.coins, plot_cap(f), f.plots, rank, f.points, Balance.points_next(rank), f.scythe, f.can, f.grace, :lists.sort(:maps.to_list(f.items)), Offerings.total())
  end

  @doc "Bits 1-5 of the core `flags` byte: rank (bits 1-3), tool in hand (bits 4-5)."
  def flags_base(%Player{farm: %State{points: points, tool: t}}), do: Bitwise.bsl(Balance.rank_of(points), 1) + Bitwise.bsl(t, 4)

  # ------------------------------------------------------------------ the swing

  @doc """
  A USE the core accepted at `tick` (`p.last_outcome` is its tier): one item, and inside the Blessing
  `Balance.blessing_points` rank points and 1 grace (up to what the can holds). Returns `{player, [LOOT]}`, plus an INV only when
  the rank changed: the client adds up the LOOTs.
  """
  def after_use(%Player{farm: f} = p, seq, tick, in_hotspot?) do
    item = swing_item(p.last_outcome)
    f = %{f | items: add(f.items, item, 1), swing_until: tick + 20, tool: 0}

    if in_hotspot? do
      Offerings.swing()
      grace = if f.grace < Balance.grace_cap(f.can), do: 1, else: 0
      rank = Balance.rank_of(f.points)
      points = Balance.blessing_points()
      f = %{f | points: f.points + points, grace: f.grace + grace}
      p = %{p | farm: f}
      loot = Wire.loot(seq, [{item, 1}], points, grace)
      if Balance.rank_of(f.points) != rank, do: {p, [loot, inv_frame(p)]}, else: {p, [loot]}
    else
      {%{p | farm: f}, [Wire.loot(seq, [{item, 1}], 0, 0)]}
    end
  end

  @doc """
  The item to announce to everyone for the swing the player just made, or `nil`: the Silver Key (item 7, the core's
  mythic tier, 1 swing in 1,000) found by a player who has planted at least once. Two reads of what the swing already
  holds; bots never plant, so a load test never gets one. The relic (9 in 1,000) is not announced: see DESIGN.md.
  """
  def rare_find(%Player{last_outcome: 5, farm: %State{planted: true}}), do: 7
  def rare_find(%Player{}), do: nil

  # the core tier's item: weeds, a seed of crop 1 or 2, of crop 3 or 4, of crop 5, the relic, the key.
  # The coin flips are the server's
  defp swing_item(0), do: 0
  defp swing_item(1), do: 16 + :rand.uniform(2)
  defp swing_item(2), do: 18 + :rand.uniform(2)
  defp swing_item(3), do: 21
  defp swing_item(4), do: 6
  defp swing_item(5), do: 7

  # adds rank points; true when the rank changed
  defp gain(%State{} = f, points) do
    f2 = %{f | points: f.points + points}
    {f2, Balance.rank_of(f2.points) != Balance.rank_of(f.points)}
  end

  defp add(items, item, n), do: Map.update(items, item, n, &(&1 + n))

  defp take(items, item, n) do
    case Map.get(items, item, 0) do
      c when c > n -> Map.put(items, item, c - n)
      c when c == n -> Map.delete(items, item)
    end
  end

  # ------------------------------------------------------------------ the actions

  @doc """
  One farming message at `tick`. `ctx` is `%{pos: {x, y}, terrain: t, pid: shard pid}`.
  Returns `{player, frames, requests}`.
  """
  def act(%Player{farm: f} = p, msg, tick, ctx) do
    case rate(f, tick) do
      {:limited, f} -> {%{p | farm: f}, [Wire.reject(op_of(msg), 43)], []}
      {:ok, f} -> do_act(%{p | farm: f}, msg, tick, ctx)
    end
  end

  # 10 a second: a bucket of 10 actions that refills half an action a tick (counted in halves)
  defp rate(%State{} = f, tick) do
    cap = 2 * Balance.rate_per_sec()
    tokens = min(f.rate_tokens + max(tick - f.rate_tick, 0), cap)

    if tokens >= 2,
      do: {:ok, %{f | rate_tick: tick, rate_tokens: tokens - 2}},
      else: {:limited, %{f | rate_tick: tick, rate_tokens: tokens}}
  end

  defp op_of({:plant, _, _, _}), do: @plant
  defp op_of({:water, _, _, _}), do: @water
  defp op_of({:harvest, _, _}), do: @harvest
  defp op_of({:sell, _}), do: @sell
  defp op_of({:buy, _, _, _}), do: @buy

  defp from(p, ctx), do: {ctx.pid, p.slot, p.id}

  defp to_stripe(tx, ty, p, ctx, tick, req) do
    ck = Chunks.chunk_of(tx, ty)
    {Stripe.stripe_of(ck), {:farm_act, from(p, ctx), tick, req}}
  end

  defp in_reach?({x, y}, tx, ty) do
    dx = (tx + 0.5) * @tile - x
    dy = (ty + 0.5) * @tile - y
    r = Balance.reach()
    tx >= 0 and ty >= 0 and tx < @world_tiles and ty < @world_tiles and dx * dx + dy * dy <= r * r
  end

  defp holding(%Player{farm: f} = p, tool), do: %{p | farm: %{f | tool: tool}}

  # the tiles a tool of `level` does around the named one: the named tile first, then the others of its
  # pattern that are inside the world (level 0 that tile, 1 a row of 3, 2 a square of 3 x 3, 3 of 5 x 5)
  defp pattern(tx, ty, level) do
    {rx, ry} = {[0, 1, 1, 2] |> Enum.at(level), [0, 0, 1, 2] |> Enum.at(level)}

    others =
      for dy <- -ry..ry, dx <- -rx..rx, {dx, dy} != {0, 0}, x = tx + dx, y = ty + dy, x >= 0 and y >= 0 and x < @world_tiles and y < @world_tiles,
          do: {x, y}

    [{tx, ty} | others]
  end

  defp requests(tiles, p, ctx, tick, make) do
    for {{x, y}, i} <- Enum.with_index(tiles), do: to_stripe(x, y, p, ctx, tick, make.(x, y, i == 0))
  end

  # PLANT digs the hole and plants: the tile is claimed by the stripe, and the plot and the seed are taken at once
  defp do_act(p, {:plant, tx, ty, crop}, tick, ctx) do
    f = p.farm
    seed = Balance.seed_item(crop)

    cond do
      not in_reach?(ctx.pos, tx, ty) -> rej(p, @plant, 32)
      crop not in 1..5 or Map.get(f.items, seed, 0) < 1 -> rej(p, @plant, 36)
      not Terrain.allowed?(ctx.terrain, (tx + 0.5) * @tile, (ty + 0.5) * @tile, 0) -> rej(p, @plant, 35)
      f.plots >= plot_cap(f) -> rej(p, @plant, 39)
      true -> took(%{p | farm: %{f | items: take(f.items, seed, 1), plots: f.plots + 1, planted: true, tool: 1}}, [to_stripe(tx, ty, p, ctx, tick, {:plant, tx, ty, crop})])
    end
  end

  # WATER: the can's level decides how many tiles. With grace, 5 a tile: the pattern is walked in order (the named tile
  # first), and each growing crop met takes one tile's grace and ripens, until the grace paid for is used up; tiles that
  # hold nothing growing cost nothing. The shard cannot see tiles, so it sends ONE request that the stripes pass on from
  # tile to tile (`Chunks.grace/7`), and the last one answers `{:grace_end, unused, ripened}`.
  defp do_act(p, {:water, tx, ty, grace?}, tick, ctx) do
    f = p.farm
    per = Balance.grace_per_tile()

    cond do
      not in_reach?(ctx.pos, tx, ty) ->
        rej(p, @water, 32)

      grace? and f.grace < per ->
        rej(p, @water, 36)

      grace? ->
        tiles = pattern(tx, ty, f.can)
        budget = min(div(f.grace, per), length(tiles))
        p = holding(p, 2)
        [{x, y} | _] = tiles
        took(%{p | farm: %{p.farm | grace: f.grace - per * budget}}, [to_stripe(x, y, p, ctx, tick, {:grace, tiles, budget, 0})])

      true ->
        reqs = requests(pattern(tx, ty, f.can), p, ctx, tick, fn x, y, named? -> {:water, x, y, false, named?} end)
        {holding(p, 2), [], reqs}
    end
  end

  # HARVEST: the scythe's level decides how many tiles are reaped
  defp do_act(p, {:harvest, tx, ty}, tick, ctx) do
    if in_reach?(ctx.pos, tx, ty) do
      reqs = requests(pattern(tx, ty, p.farm.scythe), p, ctx, tick, fn x, y, named? -> {:harvest, x, y, named?} end)
      {holding(p, 0), [], reqs}
    else
      rej(p, @harvest, 32)
    end
  end

  # SELL at a market (shop 0): the produce and the weeds, for coins, double for the crop that market wants (`Balance.wanted/2`);
  # at the church (shop 1): the relics and keys, for rank points;
  # shop 2, at the church or any market: the produce of crops 1..5 is offered instead of sold, for rank points
  # and the castle (`Balance.offer_divisor/0` coins of market value a point, the remainder lost); once the castle is whole,
  # the crop the work in hand asks for (`Balance.work_crop/1`) counts double, for the castle and the rank alike;
  # shop 3, a porter, anywhere: the produce of crops 1..5 for half the base price in all, rounded down, never doubled (weeds stay)
  defp do_act(p, {:sell, shop}, tick, ctx) do
    f = p.farm
    items = case shop do 0 -> [0, 1, 2, 3, 4, 5]; 1 -> [6, 7]; _ -> [1, 2, 3, 4, 5] end
    market = if shop == 0, do: market_at(ctx.pos)
    # the crop that counts double: only in a basket (shop 2), and only once the castle is whole; read before this offering is added
    work_crop = if shop == 2, do: Balance.work_crop_at(Offerings.total())

    cond do
      shop not in 0..3 or (shop in 0..2 and not near_shop?(ctx.pos, shop)) ->
        rej(p, @sell, 40)

      true ->
        sold = for item <- items, n = Map.get(f.items, item, 0), n > 0, do: {item, n}

        coins =
          case shop do
            0 -> Enum.sum(for {item, n} <- sold, do: n * Balance.sell_price(item) * if(item == Balance.wanted(tick, market), do: 2, else: 1))
            3 -> div(Enum.sum(for {item, n} <- sold, do: n * Balance.sell_price(item)), Balance.porter_divisor())
            _ -> 0
          end

        points =
          case shop do
            1 -> Enum.sum(for {item, n} <- sold, do: n * Balance.offer_points(item))
            2 -> div(Enum.sum(for {item, n} <- sold, do: n * Balance.sell_price(item) * if(item == work_crop, do: 2, else: 1)), Balance.offer_divisor())
            _ -> 0
          end

        if sold == [] or (shop == 2 and points == 0) or (shop == 3 and coins == 0) do
          rej(p, @sell, 42)
        else
          offered = if points > 0, do: Offerings.add(points), else: Offerings.total()
          items = Enum.reduce(sold, f.items, fn {item, _}, acc -> Map.delete(acc, item) end)
          {f, _} = gain(%{f | items: items, coins: f.coins + coins}, points)
          p = %{p | farm: f}
          {p, [Wire.sold(shop, min(coins, 0xFFFFFFFF), points, offered), inv_frame(p)], []}
        end
    end
  end

  defp do_act(p, {:buy, kind, item, count}, _tick, ctx) do
    cond do
      not near_shop?(ctx.pos, 0) -> rej(p, @buy, 40)
      count == 0 -> {p, [], []}
      true -> buy(p, kind, item, count)
    end
  end

  # BUY kind 0: seeds of crop `item` (1..5); kind 1: the tool `item` (0 scythe, 2 can) one level up; kind 2: `count` plot tiles
  defp buy(%Player{farm: f} = p, 0, crop, count) do
    price = Balance.seed_price(crop)

    cond do
      price == nil -> rej(p, @buy, 36)
      f.coins < price * count -> rej(p, @buy, 41)
      true -> bought(p, %{f | coins: f.coins - price * count, items: add(f.items, Balance.seed_item(crop), count)})
    end
  end

  defp buy(%Player{farm: f} = p, 1, tool, _count) when tool in [0, 2] do
    level = if tool == 0, do: f.scythe, else: f.can
    price = if level < Balance.max_tool(), do: if(tool == 0, do: Balance.scythe_price(level + 1), else: Balance.can_price(level + 1))

    cond do
      price == nil -> rej(p, @buy, 36)
      f.coins < price -> rej(p, @buy, 41)
      true ->
        f = %{f | coins: f.coins - price}
        bought(p, if(tool == 0, do: %{f | scythe: level + 1}, else: %{f | can: level + 1}))
    end
  end

  defp buy(%Player{farm: f} = p, 2, _item, count) do
    # the n-th bought tile costs 30 + 10n: the sum for tiles b + 1 .. b + count
    cost = Enum.sum(for n <- (f.bought + 1)..(f.bought + count)//1, do: Balance.tile_price(n))

    cond do
      f.bought + count > Balance.max_bought() -> rej(p, @buy, 39)
      f.coins < cost -> rej(p, @buy, 41)
      true -> bought(p, %{f | coins: f.coins - cost, bought: f.bought + count})
    end
  end

  defp buy(p, _kind, _item, _count), do: rej(p, @buy, 36)

  defp bought(p, f) do
    p = %{p | farm: f}
    {p, [inv_frame(p)], []}
  end

  # a plant or a grace watering took its cost at once (a plot and a seed, grace): INV says so now, and says it again if the stripe gives it back
  defp took(p, requests), do: {p, [inv_frame(p)], requests}

  defp rej(p, op, reason), do: {p, [Wire.reject(op, reason)], []}

  defp near_shop?(pos, 1), do: near?(pos, Balance.church(), Balance.shop_reach())
  defp near_shop?(pos, 2), do: near_shop?(pos, 1) or near_shop?(pos, 0)
  defp near_shop?(pos, 0), do: Enum.any?(Balance.markets(), &near?(pos, &1, Balance.shop_reach()))

  # the index of the market whose reach holds `pos` (the markets are thousands of units apart), or nil
  defp market_at(pos), do: Enum.find_index(Balance.markets(), &near?(pos, &1, Balance.shop_reach()))

  defp near?({x, y}, {sx, sy}, r), do: (x - sx) * (x - sx) + (y - sy) * (y - sy) <= r * r

  # ------------------------------------------------------------------ what a stripe answers

  @doc """
  A stripe's answer to one of this player's requests: `{:reject, reason, req}` and `{:skipped, req}` give
  back what the request cost (a seed and a plot, or grace); `{:harvested, crop, blessed?}` pays the loot;
  `{:helped, crop}` pays a helper. Returns `{player, frames}`.
  """
  def on_res(%Player{farm: f} = p, op, {:reject, reason, req}) do
    p = %{p | farm: refund(f, req)}
    frames = [Wire.reject(op, reason)]
    if cost?(req), do: {p, frames ++ [inv_frame(p)]}, else: {p, frames}
  end

  # the end of a grace watering: the tiles' grace not used is given back; nothing growing in the whole pattern is a reject
  def on_res(%Player{farm: f} = p, op, {:grace_end, unused, ripened}) do
    f = %{f | grace: min(f.grace + unused * Balance.grace_per_tile(), Balance.grace_cap(f.can))}
    p = %{p | farm: f}
    reject = if ripened == 0, do: [Wire.reject(op, 38)], else: []
    {p, if(unused > 0, do: reject ++ [inv_frame(p)], else: reject)}
  end

  def on_res(%Player{farm: f} = p, _op, {:skipped, req}) do
    p = %{p | farm: refund(f, req)}
    {p, [inv_frame(p)]}
  end

  def on_res(%Player{farm: f} = p, @harvest, {:harvested, crop, blessed?}) do
    item = Balance.item_of_crop(crop)
    count = Balance.yield(blessed?)
    seed = Balance.seed_item(crop)
    back = Balance.seeds_back(crop)
    points = Balance.harvest_points(crop)
    items = if back > 0, do: add(add(f.items, item, count), seed, back), else: add(f.items, item, count)
    {f, _} = gain(%{f | items: items, plots: max(f.plots - 1, 0)}, points)
    p = %{p | farm: f}
    loot = if back > 0, do: [{item, count}, {seed, back}], else: [{item, count}]
    # INV after every harvest: the plots used changed
    {p, [Wire.loot(0, loot, points, 0), inv_frame(p)]}
  end

  def on_res(%Player{farm: f} = p, @water, {:helped, crop}) do
    seed = Balance.seed_item(crop)
    points = Balance.help_points()
    {f, ranked?} = gain(%{f | items: add(f.items, seed, 1)}, points)
    p = %{p | farm: f}
    loot = Wire.loot(0, [{seed, 1}], points, 0)
    if ranked?, do: {p, [loot, inv_frame(p)]}, else: {p, [loot]}
  end

  # what a refused or skipped request had cost the player
  defp refund(f, {:plant, _, _, crop}), do: %{f | items: add(f.items, Balance.seed_item(crop), 1), plots: max(f.plots - 1, 0)}
  defp refund(f, {:water, _, _, true, _}), do: %{f | grace: min(f.grace + Balance.grace_per_tile(), Balance.grace_cap(f.can))}
  defp refund(f, _), do: f

  defp cost?({:plant, _, _, _}), do: true
  defp cost?({:water, _, _, true, _}), do: true
  defp cost?(_), do: false

  @doc "A tile of the player was freed by rot."
  def on_freed(%Player{farm: f} = p) do
    p = %{p | farm: %{f | plots: max(f.plots - 1, 0)}}
    {p, [inv_frame(p)]}
  end
end
