defmodule NetherFarm.Farm.Balance do
  @moduledoc """
  Every number of the farming layer that is a matter of balance, in one place to tune: growth,
  prices, tools, plots, ranks. (The core's numbers are `NetherFarm.Core`'s and never change.)

  Time is in ticks (20 a second); the tables below are written in seconds and turned into ticks.
  Ids: items `0..7` (0 weeds, 1..5 the produce of crop `c`, 6 relic, 7 key), a seed of crop `c` is
  item `16 + c`, crops `1..5`. Tools: 0 scythe, 1 seeds, 2 can.
  """

  @tps 20

  # ---------------------------------------------------------------- growth

  # seconds a crop spends in each of its stages 0, 1, 2 before it is ripe (stage 3), by crop 1..5
  @stage_secs %{1 => 10, 2 => 30, 3 => 50, 4 => 80, 5 => 120}
  # a ripe crop rots after this long (the tile is freed); `rot_warn` of that window is its last quarter's start
  @rot_secs 600
  @rot_warn_secs 450
  # a watering takes this many per mille off the time left to the next stage, whatever the can
  @water_cut_permille 400
  # waterings (by different players) a stage takes
  @waters_per_stage 2
  # a blessed crop (grace, or the Blessing landing on it) gives this many items at harvest, else `@yield`
  @yield 5
  @yield_blessed 8
  # how far from the Blessing's new centre a landing reaches (units)
  @landing_radius 250.0

  def tps, do: @tps
  def secs(s), do: scale(s * @tps)

  # a test seam: every duration above times this many per mille (1000 in the game)
  defp scale(ticks), do: max(div(ticks * :persistent_term.get({__MODULE__, :time_permille}, 1000), 1000), 1)

  @doc "Test hook: make every growth and rot time `permille / 1000` of itself (1000 restores them)."
  def set_time_scale(permille), do: :persistent_term.put({__MODULE__, :time_permille}, permille)

  def stage_ticks(crop), do: secs(Map.fetch!(@stage_secs, crop))
  def rot_ticks, do: secs(@rot_secs)
  def rot_warn_ticks, do: secs(@rot_warn_secs)
  def water_cut, do: @water_cut_permille
  def waters_per_stage, do: @waters_per_stage
  def yield(blessed?), do: if(blessed?, do: @yield_blessed, else: @yield)
  def landing_radius, do: @landing_radius

  # ---------------------------------------------------------------- the land's rebuilding

  # `restoration_steps()[i]` is the total of offerings (rank points given at the church, by everyone, since the
  # server started) at which the land's stage i + 1 begins. The client keeps the same table (`RESTORATION` in
  # `web/game.js`) to draw the land from the total alone: change both together. After the eighth the count goes on
  # forever as further works of `@work_points` each (work n is done at `last step + n * work_points`); the client
  # names work n after the hamlet landmark `rem(n - 1, 9)`.
  @restoration_steps [40, 150, 500, 1500, 4000, 10000, 25000, 60000]
  @work_points 3000

  def restoration_steps, do: @restoration_steps
  def work_points, do: @work_points

  # every this many swings made inside the Blessing, by anyone, add one point to the castle's total, but never
  # more than `@crowd_points_per_minute` a minute on average since the server started: a small crowd counts for
  # little, and a huge one can't rebuild the castle before anyone has offered anything
  @crowd_swings_per_point 100
  @crowd_points_per_minute 2
  def crowd_swings_per_point, do: @crowd_swings_per_point
  def crowd_points_per_minute, do: @crowd_points_per_minute

  @doc "The crowd's share of the castle's total: from the swings made inside the Blessing and the seconds the server has been up."
  def crowd_points(swings, up_secs), do: min(div(swings, @crowd_swings_per_point), div(max(up_secs, 0) * @crowd_points_per_minute, 60))

  @doc "The land's stage (0 to 8) at a total of offerings."
  def restoration_stage(total), do: Enum.count(@restoration_steps, &(total >= &1))

  @doc "The works done after the eighth step (0 until the total is a work's points past the last step), and the landmark (0 to 8) the next one restores."
  def restoration_works(total), do: max(div(total - List.last(@restoration_steps), @work_points), 0)
  def restoration_landmark(total), do: rem(restoration_works(total), 9)

  # The crop (1..5) each landmark's work asks for, by landmark 0..8 (the order of the altars; the client keeps the same table,
  # `WORK_CROPS` in `web/game.js`: change both together): the ferry's boat, the tower's bell, Gatehill's gate, the lotus pools, the
  # Muster's dummies, the mill's sail, the Stonering, the well's bucket, the queen's head. Offered in a basket while that work is the
  # one in hand, the crop counts double (the castle and the rank points alike).
  @work_crops [2, 1, 3, 4, 1, 3, 5, 2, 5]
  def work_crops, do: @work_crops
  def work_crop(landmark), do: Enum.at(@work_crops, landmark)

  @doc "The crop that counts double in a basket at a total of offerings: nil until the castle is whole (the eighth step), then the work in hand's."
  def work_crop_at(total), do: if(restoration_stage(total) >= 8, do: work_crop(restoration_landmark(total)))

  # ---------------------------------------------------------------- the farmer

  # plots by rank 0..7, and what BUY plot tiles adds (the n-th costs 30 + 10n, at most `max_bought`)
  @plot_cap [6, 9, 12, 16, 20, 25, 30, 36]
  @max_bought 64
  @max_tool 3
  # price of tool level 1, 2, 3
  @scythe_price [200, 800, 3200]
  @can_price [150, 600, 2400]
  # grace the can holds, and what watering one tile with it takes, by can level
  @grace_cap [30, 45, 60, 90]
  @grace_per_tile 5
  # crop seeds the farmer starts with: {crop, count}
  @starter_seeds [{1, 6}]
  # actions (every farming message) allowed per second
  @rate_per_sec 10
  @reach 85.0
  @shop_reach 80.0
  # the church, and the offset of a market from the altar it stands at (just outside the Blessing)
  @church {5240.0, 5090.0}
  @market_offset {-217.0, 110.0}
  @altars (for x <- [2000.0, 5000.0, 8000.0], y <- [2000.0, 5000.0, 8000.0], do: {x, y})
  @markets (for {ax, ay} <- @altars, do: {ax + elem(@market_offset, 0), ay + elem(@market_offset, 1)})

  def plot_cap(rank), do: Enum.at(@plot_cap, rank)
  def max_bought, do: @max_bought
  def max_tool, do: @max_tool
  def scythe_price(next_level), do: Enum.at(@scythe_price, next_level - 1)
  def can_price(next_level), do: Enum.at(@can_price, next_level - 1)
  def grace_cap(can), do: Enum.at(@grace_cap, can)
  def grace_per_tile, do: @grace_per_tile
  def starter_seeds, do: @starter_seeds
  def rate_per_sec, do: @rate_per_sec
  def reach, do: @reach
  def shop_reach, do: @shop_reach
  def church, do: @church
  def markets, do: @markets

  @doc "What the n-th bought plot tile costs."
  def tile_price(n), do: 30 + 10 * n

  # ---------------------------------------------------------------- prices and wants

  # coins to buy a seed of crop 1..5, coins for one item sold at a market (weeds, then the produce of crop 1..5)
  @seed_price %{1 => 2, 2 => 7, 3 => 14, 4 => 28, 5 => 55}
  @sell_price %{0 => 1, 1 => 2, 2 => 8, 3 => 16, 4 => 32, 5 => 65}
  # rank points one harvest of crop 1..5 gives, and the seeds of the same crop it gives back
  @harvest_points %{1 => 2, 2 => 3, 3 => 5, 4 => 8, 5 => 12}
  @seeds_back %{1 => 1, 2 => 0, 3 => 0, 4 => 0, 5 => 0}
  # points an offering at the church gives: relic (item 6), key (item 7)
  @offer_points %{6 => 60, 7 => 150}
  # offering produce (SELL shop 2): one rank point and one point of the castle per this many coins of base market value
  @offer_divisor 4
  # what a helper gets for watering someone else's crop: a seed of it and these points
  @help_points 3
  # the crop market `i` (0..8, `markets/0`) wants, by period `k = tick div 3600` (3 minutes): `@wants[rem(k + 7 * i, 20)]`, one fixed
  # list and stride that the client has too, so nothing is sent. It pays double there, for that market only.
  @wants [1, 2, 1, 3, 2, 1, 4, 2, 3, 1, 5, 2, 1, 3, 4, 2, 1, 5, 3, 2]
  @want_ticks 3600
  @want_stride 7
  # a porter (SELL shop 3) takes the produce of crops 1..5 anywhere, for this share of the base price, rounded down, never doubled
  @porter_divisor 2

  def seed_price(crop), do: Map.get(@seed_price, crop)
  def sell_price(item), do: Map.get(@sell_price, item)
  def harvest_points(crop), do: Map.fetch!(@harvest_points, crop)
  def seeds_back(crop), do: Map.fetch!(@seeds_back, crop)
  def offer_points(item), do: Map.get(@offer_points, item)
  def offer_divisor, do: @offer_divisor
  def help_points, do: @help_points
  def item_of_crop(crop), do: crop
  def seed_item(crop), do: 16 + crop

  def want_ticks, do: @want_ticks
  def porter_divisor, do: @porter_divisor
  def wants, do: @wants
  def want_stride, do: @want_stride

  @doc "The crop market `market` (0..8) wants at `tick`: its produce sells for double there."
  def wanted(tick, market), do: Enum.at(@wants, rem(div(tick, @want_ticks) + @want_stride * market, length(@wants)))

  # ---------------------------------------------------------------- ranks

  # rank points a swing inside the Blessing gives (grace stays 1 a swing); the crowd's share of the castle counts swings, not points
  @blessing_points 2
  def blessing_points, do: @blessing_points

  # points at which rank 0..7 starts
  @rank_points [0, 20, 60, 150, 350, 800, 1800, 4000]

  @doc "The rank (0..7) of a point total."
  def rank_of(p) when p >= 4000, do: 7
  def rank_of(p) when p >= 1800, do: 6
  def rank_of(p) when p >= 800, do: 5
  def rank_of(p) when p >= 350, do: 4
  def rank_of(p) when p >= 150, do: 3
  def rank_of(p) when p >= 60, do: 2
  def rank_of(p) when p >= 20, do: 1
  def rank_of(_), do: 0

  @doc "The points the next rank needs (the last threshold again at the top)."
  def points_next(rank), do: Enum.at(@rank_points, rank + 1, List.last(@rank_points))
end
