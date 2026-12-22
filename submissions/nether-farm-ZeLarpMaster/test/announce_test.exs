defmodule NetherFarm.AnnounceTest do
  # News of a rare find: who is a farmer, the bytes, who is told (everyone but the finder, in any shard), the 5 s
  # cooldown (here 600 ms, set by FarmNet.start_world).
  use ExUnit.Case, async: false, parameterize: NetherFarm.FarmNet.modes()

  alias NetherFarm.{Announce, FarmNet, Player, Wire}
  alias NetherFarm.Farm.Play

  setup %{mode: mode}, do: {:ok, world: FarmNet.start_world(hotspot: {9000.0, 9000.0}, mode: mode)}

  defp news(c), do: for({0xA9, <<id::32-little, item, x::float-32-little, y::float-32-little, n, name::binary-size(n)>>} <- c.log, do: {id, item, x, y, name})

  defp join(w, shard, name, x, y) do
    c = FarmNet.connect(w, shard, name)
    FarmNet.teleport(c, x, y)
    c
  end

  test "the bytes" do
    assert Wire.announce(5, 7, 1.5, 2.5, "Wren") ==
             <<19::16-little, 0xA9, 5::32-little, 7, 1.5::float-32-little, 2.5::float-32-little, 4, "Wren">>
  end

  test "only a key from a player who has planted is news" do
    {p, _} = Play.join(%Player{id: 7, slot: 3, name: "t", last_outcome: 5})
    assert Play.rare_find(p) == nil
    assert Play.rare_find(%{p | farm: %{p.farm | planted: true}}) == 7
    for tier <- [0, 1, 2, 3, 4], do: assert(Play.rare_find(%{p | farm: %{p.farm | planted: true}, last_outcome: tier}) == nil)
  end

  test "planting makes a farmer" do
    {p, _} = Play.join(%Player{id: 7, slot: 3, name: "t"})
    refute p.farm.planted
    p = %{p | farm: %{p.farm | items: %{17 => 5}}}
    {p, _, _} = Play.act(p, {:plant, 10, 10, 1}, 1, %{pos: {262.5, 262.5}, terrain: NetherFarm.Terrain.open(), pid: self()})
    assert p.farm.planted
  end

  test "everyone but the finder is told, in any shard; a second find inside the cooldown is not", %{world: w} do
    finder = join(w, 0, "Wren", 3000.0, 3000.0)
    near = join(w, 1, "near", 3050.0, 3000.0)
    far = join(w, 5, "far", 9000.0, 1000.0)
    FarmNet.tick(w, 6)
    Announce.found(finder.id, "Wren", 7, 3000.0, 3000.0)
    Announce.found(finder.id, "Wren", 7, 3000.0, 3000.0)
    [finder, near, far] = FarmNet.run(w, [finder, near, far], 4)
    assert news(finder) == []
    assert news(near) == [{finder.id, 7, 3000.0, 3000.0, "Wren"}]
    assert news(far) == [{finder.id, 7, 3000.0, 3000.0, "Wren"}]
    # after the cooldown the next one is told
    Process.sleep(700)
    Announce.found(near.id, "near", 7, 3050.0, 3000.0)
    [finder, near, far] = FarmNet.run(w, [finder, near, far], 4)
    assert length(news(finder)) == 1 and length(news(near)) == 1 and length(news(far)) == 2
  end
end
