defmodule NetherFarm.UseTest do
  use ExUnit.Case, async: true

  alias NetherFarm.{Core, Player, Terrain, Wire}

  test "the USE table is data/core.json's" do
    assert Core.use_table() == [{600, 1}, {250, 5}, {100, 25}, {40, 100}, {9, 1000}, {1, 10_000}]
    assert Core.use_table() |> Enum.map(&elem(&1, 0)) |> Enum.sum() == 1000
  end

  test "roll maps every draw 0..999 to its outcome by cumulative weight" do
    assert Core.roll(0) == {0, 1}
    assert Core.roll(599) == {0, 1}
    assert Core.roll(600) == {1, 5}
    assert Core.roll(849) == {1, 5}
    assert Core.roll(850) == {2, 25}
    assert Core.roll(949) == {2, 25}
    assert Core.roll(950) == {3, 100}
    assert Core.roll(989) == {3, 100}
    assert Core.roll(990) == {4, 1000}
    assert Core.roll(998) == {4, 1000}
    assert Core.roll(999) == {5, 10_000}

    counts = Enum.frequencies_by(0..999, fn r -> r |> Core.roll() |> elem(0) end)
    assert counts == %{0 => 600, 1 => 250, 2 => 100, 3 => 40, 4 => 9, 5 => 1}
  end

  test "random rolls follow the odds" do
    n = 100_000
    counts = Enum.frequencies_by(1..n, fn _ -> Core.roll_random() |> elem(0) end)

    for {weight, i} <- Enum.with_index(Enum.map(Core.use_table(), &elem(&1, 0))) do
      expected = n * weight / 1000
      sigma = :math.sqrt(n * weight / 1000 * (1 - weight / 1000))
      assert abs(Map.get(counts, i, 0) - expected) < 5 * sigma, "outcome #{i}"
    end
  end

  defp player, do: %Player{id: 1, name: "a", x: 100.0, y: 100.0}

  test "a USE answers with RESULT and the running total" do
    {p, [frame]} = Player.apply_msg(player(), {:use, 41}, 10, Terrain.open())
    <<15::16-little, 0x85, 41::32-little, outcome::16-little, balance::64-little>> = frame
    {_, reward} = Enum.at(Core.use_table(), outcome)
    assert balance == reward and p.use_total == reward
    assert p.last_use == 10
  end

  test "the cooldown is 20 ticks, counted from the tick of the last accepted USE" do
    t = Terrain.open()
    {p, [_]} = Player.apply_msg(player(), {:use, 1}, 100, t)
    # 19 ticks later: too soon, and a rejected USE does not restart the cooldown
    assert {^p, [reject]} = Player.apply_msg(p, {:use, 2}, 119, t)
    assert reject == Wire.reject(0x03, 15)
    {p2, [<<15::16-little, 0x85, 3::32-little, _::binary>>]} = Player.apply_msg(p, {:use, 3}, 120, t)
    assert p2.last_use == 120
    assert {_, [^reject]} = Player.apply_msg(p2, {:use, 4}, 139, t)
  end

  test "the balance only adds up USE rewards" do
    t = Terrain.open()
    rewards = Core.use_table() |> Enum.map(&elem(&1, 1))

    {p, sum} =
      Enum.reduce(0..50, {player(), 0}, fn i, {p, sum} ->
        {p, [<<15::16-little, 0x85, ^i::32-little, outcome::16-little, balance::64-little>>]} =
          Player.apply_msg(p, {:use, i}, i * 20, t)

        sum = sum + Enum.at(rewards, outcome)
        assert balance == sum
        {p, sum}
      end)

    assert p.use_total == sum
  end

  test "LAYER 0 is a no-op, any other layer is REJECT(4, 16)" do
    t = Terrain.open()
    assert {p, []} = Player.apply_msg(player(), {:layer, 1, 0}, 1, t)
    assert p.layer == 0
    for layer <- [1, 2, 3, 4, 200], do: assert({^p, [<<3::16-little, 0x88, 4, 16>>]} = Player.apply_msg(p, {:layer, 2, layer}, 1, t))
  end

  test "HELLO again is rejected, and MOVE sets the direction and the acked seq" do
    t = Terrain.open()
    assert {_, [<<3::16-little, 0x88, 1, 1>>]} = Player.apply_msg(player(), {:hello, "x"}, 1, t)
    {p, []} = Player.apply_msg(player(), {:move, 12, 3.0, -4.0}, 1, t)
    assert p.move_seq == 12 and {p.dx, p.dy} == NetherFarm.Movement.unit_dir(3.0, -4.0)
    p = Player.move(p, t)
    assert_in_delta p.x, 103.0, 1.0e-4
    assert_in_delta p.y, 96.0, 1.0e-4
    {p, []} = Player.apply_msg(p, {:move, 13, 0.0, 0.0}, 2, t)
    assert Player.move(p, t) == p
  end

  test "names: ASCII letters, digits and space _ - . only, at most 16 bytes" do
    assert Player.clean_name("Ann_1-b.c d", 5) == "Ann_1-b.c d"
    assert Player.clean_name("a<b>c!", 5) == "abc"
    assert Player.clean_name("", 5) == "farmer5"
    assert Player.clean_name("***", 5) == "farmer5"
    assert Player.clean_name(String.duplicate("x", 17), 5) == "farmer5"
    assert Player.clean_name(String.duplicate("x", 16), 5) == String.duplicate("x", 16)
    assert Player.clean_name("é", 5) == "farmer5"
  end
end
