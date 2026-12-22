defmodule NetherFarm.TerrainShardTest do
  # The layer masks on a real shard: a client over UDP asks for a layer and the native step answers or REJECTs.
  # (The map's parser and rules are in terrain_test.exs.) Runs in every receive mode of the shard.
  use ExUnit.Case, async: false, parameterize: NetherFarm.FarmNet.modes()

  alias NetherFarm.{ShardClient, Terrain, ViewNif, Wire}

  setup %{mode: mode} do
    # every cell allows layers 0, 1, 2 (7); free 3: layer 2 is locked
    rows = for _ <- 0..399, do: String.duplicate("7", 400)
    {:ok, t} = Terrain.parse(Enum.join(["free 3", "hotspot 1" | rows], "\n") <> "\n")
    {:ok, ShardClient.start(t, mode, true)}
  end

  defp phase1(ctx, tick), do: ShardClient.phase1(ctx, tick)
  defp await(ctx, fun), do: ShardClient.await(ctx, fun)
  defp send_rel(ctx, sid, seq, frame), do: ShardClient.send_rel(ctx, sid, seq, frame)

  test "REJECT 17 for a locked layer the cell allows, 16 for one it does not, none for a free one", ctx do
    sid = ShardClient.connect(ctx)
    send_rel(ctx, sid, 1, Wire.hello_frame("eve"))
    await(ctx, &(map_size(&1.pending) == 1))
    phase1(ctx, 1)
    [{_, s}] = Map.to_list(:sys.get_state(ctx.shard).sessions)
    slot = s.player.slot
    events = fn -> [{_, s}] = Map.to_list(:sys.get_state(ctx.shard).sessions); s.events end
    # the welcome and hotspot frames went out already; only what the LAYERs queue is left
    assert events.() == []

    send_rel(ctx, sid, 2, Wire.layer_frame(1, 2))
    await(ctx, &(map_size(&1.pending) == 1))
    assert :ok = ViewNif.sess_hold(slot, true)
    phase1(ctx, 2)
    assert events.() == [Wire.reject(0x04, 17)]
    assert {_, _, _, _, 0, _, _, _, _} = ViewNif.p1_peek(slot, 2)
    :ok = ViewNif.sess_hold(slot, false)
    phase1(ctx, 3)
    assert events.() == []

    send_rel(ctx, sid, 3, Wire.layer_frame(2, 3))
    await(ctx, &(map_size(&1.pending) == 1))
    assert :ok = ViewNif.sess_hold(slot, true)
    phase1(ctx, 4)
    assert events.() == [Wire.reject(0x04, 16)]
    assert {_, _, _, _, 0, _, _, _, _} = ViewNif.p1_peek(slot, 4)
    :ok = ViewNif.sess_hold(slot, false)
    phase1(ctx, 5)

    # layer 1 is free and the cell allows it: switched, no reject
    send_rel(ctx, sid, 4, Wire.layer_frame(3, 1))
    await(ctx, &(map_size(&1.pending) == 1))
    phase1(ctx, 6)
    assert {_, _, _, _, 1, _, _, _, _} = ViewNif.p1_peek(slot, 6)
  end
end
