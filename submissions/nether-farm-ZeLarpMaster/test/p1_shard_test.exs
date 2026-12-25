defmodule NetherFarm.P1ShardTest do
  # The shard around the native step: a real shard process on a loopback port, a client that does the
  # handshake, and the shard's phase 1 driven by hand. Only the sessions with work are visited, the idle
  # ones are found by the periodic scan, a drop closes the native player.
  use ExUnit.Case, async: false, parameterize: NetherFarm.FarmNet.modes()

  alias NetherFarm.{ShardClient, Terrain, ViewNif, Wire}

  setup %{mode: mode} do
    {:ok, ShardClient.start(Terrain.open(), mode)}
  end

  defp connect(ctx), do: ShardClient.connect(ctx)
  defp send_rel(ctx, sid, seq, frame), do: ShardClient.send_rel(ctx, sid, seq, frame)
  defp await(ctx, fun), do: ShardClient.await(ctx, fun)
  defp phase1(ctx, tick), do: ShardClient.phase1(ctx, tick)
  defp only_player(ctx), do: ShardClient.only_player(ctx)

  # positions are 32-bit floats: a step across 4096 loses a bit that the test's 64-bit sum keeps
  defp f32(v) do
    <<r::float-32>> = <<v::float-32>>
    r
  end

  test "join, move, layer, idle drop, bye: only the sessions with work are visited", ctx do
    sid = connect(ctx)
    assert phase1(ctx, 1) == 0
    send_rel(ctx, sid, 1, Wire.hello_frame("bob"))
    await(ctx, &(map_size(&1.pending) == 1))
    assert phase1(ctx, 2) == 1
    st = :sys.get_state(ctx.shard)
    # the welcome and the hotspot went to the native session: nothing is left pending
    assert st.pending == %{}
    assert byte_size(st.live) == 2
    p = only_player(ctx).player
    {x0, y0, +0.0, +0.0, 0, 0, _, 1, _} = ViewNif.p1_peek(p.slot, 2)

    # a MOVE (seq 7 of the client's) moves the player five units this very tick
    send_rel(ctx, sid, 2, Wire.move_frame(7, 1.0, 0.0))
    await(ctx, &(map_size(&1.pending) == 1))
    assert phase1(ctx, 3) == 1
    {x1, y1, 1.0, +0.0, 0, 7, rec, _, _} = ViewNif.p1_peek(p.slot, 3)
    assert x1 == f32(min(x0 + 5.0, 10_000.0)) and y1 == y0
    assert rec == Wire.state_record(p.id, x1, y1, 0)
    # no message: it keeps walking, nothing is pending
    assert :sys.get_state(ctx.shard).pending == %{}
    assert phase1(ctx, 4) == 1
    {x2, _, _, _, _, 7, _, _, _} = ViewNif.p1_peek(p.slot, 4)
    assert x2 == f32(min(x1 + 5.0, 10_000.0))

    # two MOVEs in one tick: they apply in order, the last one stays
    send_rel(ctx, sid, 3, Wire.move_frame(8, 0.0, 1.0))
    send_rel(ctx, sid, 4, Wire.move_frame(9, 0.0, -1.0))
    await(ctx, &(map_size(&1.pending) == 1 and length(hd(Map.values(&1.sessions)).inbox) == 2))
    assert phase1(ctx, 5) == 1
    assert {_, _, +0.0, -1.0, 0, 9, _, _, _} = ViewNif.p1_peek(p.slot, 5)

    # a LAYER the open map refuses: a REJECT is queued; the native session is busy (a stale chunk holds
    # it), so the shard keeps the frame, stays pending, and hands it over on the next tick
    send_rel(ctx, sid, 5, Wire.layer_frame(8, 2))
    await(ctx, &(map_size(&1.pending) == 1))
    assert :ok = ViewNif.sess_hold(p.slot, true)
    assert phase1(ctx, 6) == 1
    assert {_, _, _, _, 0, 9, _, 0, _} = ViewNif.p1_peek(p.slot, 6)
    st = :sys.get_state(ctx.shard)
    assert map_size(st.pending) == 1
    assert only_player(ctx).events == [Wire.reject(0x04, 16)]
    assert :ok = ViewNif.sess_hold(p.slot, false)
    assert phase1(ctx, 7) == 1
    assert :sys.get_state(ctx.shard).pending == %{}
    assert only_player(ctx).events == []

    # an idle session is found by the scan (every 20 ticks, staggered by shard index: idx 3 -> ticks
    # with rem(tick + 3, 20) == 0), not at every tick
    ShardClient.age(ctx)

    assert phase1(ctx, 16) == 1
    assert phase1(ctx, 17) == 0
    assert :sys.get_state(ctx.shard).sessions == %{}
    assert :inactive = ViewNif.p1_peek(p.slot, 17)
  end

  test "a bye closes the native player at once; a client that never says HELLO is dropped by the scan", ctx do
    sid = connect(ctx)
    send_rel(ctx, sid, 1, Wire.hello_frame("amy"))
    await(ctx, &(map_size(&1.pending) == 1))
    assert phase1(ctx, 1) == 1
    p = only_player(ctx).player
    assert is_tuple(ViewNif.p1_peek(p.slot, 1))
    ShardClient.send_raw(ctx, <<6, sid::32-little>>)
    # (a drain mode reads the BYE now: a phase 1 of the same tick, which only closes the player)
    ShardClient.drain(ctx, 1)
    await(ctx, &(&1.sessions == %{}))
    assert :inactive = ViewNif.p1_peek(p.slot, 1)
    assert phase1(ctx, 2) == 0

    # connected, no HELLO for more than 5 s: the scan drops it (its peer gets a BYE)
    _sid2 = connect(ctx)
    :sys.replace_state(ctx.shard, fn st ->
      %{st | sessions: Map.new(st.sessions, fn {a, s} -> {a, %{s | connected_at: s.connected_at - 6000}} end)}
    end)

    assert phase1(ctx, 36) == 0
    assert map_size(:sys.get_state(ctx.shard).sessions) == 1
    assert phase1(ctx, 37) == 0
    assert :sys.get_state(ctx.shard).sessions == %{}
    assert {:ok, {_, _, <<6, _::32-little>>}} = :gen_udp.recv(ctx.c, 0, 2000)
  end

  test "the hotspot announcement reaches every player, and a malformed message drops the client", ctx do
    sid = connect(ctx)
    send_rel(ctx, sid, 1, Wire.hello_frame("zed"))
    await(ctx, &(map_size(&1.pending) == 1))
    assert phase1(ctx, 1) == 1
    assert :sys.get_state(ctx.shard).pending == %{}
    # a new hotspot period: the frame is queued for everyone with a player, and handed over in the same tick
    assert phase1(ctx, 1200) == 1
    assert :sys.get_state(ctx.shard).pending == %{}
    assert only_player(ctx).events == []
    assert {_, _, _, _, false} = ViewNif.sess_info(only_player(ctx).player.slot)
    send_rel(ctx, sid, 2, <<0, 0, 0>>)
    await(ctx, &(map_size(&1.pending) == 1))
    assert phase1(ctx, 1201) == 0
    assert :sys.get_state(ctx.shard).sessions == %{}
  end
end
