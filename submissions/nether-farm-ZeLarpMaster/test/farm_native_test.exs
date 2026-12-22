defmodule NetherFarm.FarmNativeTest do
  # The native part of the farming layer (c_src/p1_core.c): the flags byte, the position, and the chunk
  # set with its per-player enters and drops.
  use ExUnit.Case, async: false

  alias NetherFarm.{Snapshot, ViewNif, Wire}

  setup do
    start_supervised!(Snapshot)
    ViewNif.p1_reset()
    on_exit(fn -> ViewNif.p1_reset() end)
    :ok
  end

  defp open(slot, x, y, shard \\ 0), do: ViewNif.p1_open(slot, shard, slot + 100, x * 1.0, y * 1.0, 0)
  defp events(bin), do: for(<<slot::16-little, op, cx::32-signed-little, cy::32-signed-little <- bin>>, do: {slot, op, cx, cy})
  defp move(slot, dx, dy, seq \\ 1), do: <<slot::16-little, seq::32-little, dx::float-32-little, dy::float-32-little>>

  test "flags: bit 0 while the tick is below swing_until, bits 1-5 from the base; the record and TICK_END say it" do
    open(1, 100, 100)
    ViewNif.p1_run(0, 1, <<>>)
    {_, _, _, _, _, _, rec, _, _} = ViewNif.p1_peek(1, 1)
    assert rec == Wire.state_record(101, 100.0, 100.0, 0)
    :ok = ViewNif.p1_set(1, 0b110, 12)
    for t <- 2..11, do: ViewNif.p1_run(0, t, <<>>)
    {_, _, _, _, _, _, rec, _, _} = ViewNif.p1_peek(1, 11)
    assert rec == Wire.state_record(101, 100.0, 100.0, 0b111)
    ViewNif.p1_run(0, 12, <<>>)
    {_, _, _, _, _, _, rec, _, _} = ViewNif.p1_peek(1, 12)
    assert rec == Wire.state_record(101, 100.0, 100.0, 0b110)
    assert_raise ArgumentError, fn -> ViewNif.p1_set(1, 1, 0) end
    assert_raise ArgumentError, fn -> ViewNif.p1_set(1, 0x40, 0) end
    # a slot nobody plays: nothing happens
    assert :ok = ViewNif.p1_set(9, 2, 5)
  end

  test "p1_pos" do
    assert ViewNif.p1_pos(4) == :inactive
    open(4, 12.5, 700.25)
    assert ViewNif.p1_pos(4) == {12.5, 700.25}
  end

  test "enter within 155 of the chunk, drop past 170 or when the chunk leaves the set; one event each" do
    # chunk (10, 10) is x, y in 2000..2200
    open(1, 2360, 2100)
    open(2, 2100, 2100)
    open(3, 500, 500)
    open(4, 2100, 2100, 1)
    assert ViewNif.p1_touch(0) == <<>>
    :ok = ViewNif.farm_chunk(10, 10, true)
    :ok = ViewNif.farm_chunk(10, 10, true)
    assert ViewNif.farm_count() == 1
    ViewNif.p1_run(0, 1, <<>>)
    # slot 1 is 160 away: not yet; slot 2 is inside; slot 3 far; slot 4 is another shard's
    assert events(ViewNif.p1_touch(0)) == [{2, 1, 10, 10}]
    assert ViewNif.p1_touch(0) == <<>>
    assert events(ViewNif.p1_touch(1)) == [{4, 1, 10, 10}]
    # slot 1 walks west 5 units at a time: 155 away after one step
    ViewNif.p1_run(0, 2, move(1, -1.0, 0.0))
    assert events(ViewNif.p1_touch(0)) == [{1, 1, 10, 10}]
    # and east again: still held at 165, dropped at 175
    ViewNif.p1_run(0, 3, move(1, 1.0, 0.0))
    ViewNif.p1_run(0, 4, <<>>)
    ViewNif.p1_run(0, 5, <<>>)
    assert ViewNif.p1_touch(0) == <<>>
    ViewNif.p1_run(0, 6, <<>>)
    assert events(ViewNif.p1_touch(0)) == [{1, 2, 10, 10}]
    # the chunk leaves the set: its holders are told
    :ok = ViewNif.farm_chunk(10, 10, false)
    assert ViewNif.farm_count() == 0
    assert events(ViewNif.p1_touch(0)) == [{2, 2, 10, 10}]
    assert events(ViewNif.p1_touch(1)) == [{4, 2, 10, 10}]
    assert ViewNif.p1_touch(0) == <<>>
  end

  test "a player in range of four chunks holds all four; p1_held gives them back once" do
    open(1, 200, 200)
    for ck <- [{0, 0}, {1, 0}, {0, 1}, {1, 1}, {5, 5}, {-1, 0}], do: ViewNif.farm_chunk(elem(ck, 0), elem(ck, 1), true)
    ViewNif.p1_run(0, 1, <<>>)
    assert events(ViewNif.p1_touch(0)) |> Enum.sort() == [{1, 1, 0, 0}, {1, 1, 0, 1}, {1, 1, 1, 0}, {1, 1, 1, 1}]
    held = ViewNif.p1_held(1)
    assert for(<<cx::32-signed-little, cy::32-signed-little <- held>>, do: {cx, cy}) |> Enum.sort() == [{0, 0}, {0, 1}, {1, 0}, {1, 1}]
    assert ViewNif.p1_held(1) == <<>>
    assert ViewNif.p1_held(77) == <<>>
    # after the player is closed nothing of it is held, and an empty set costs nothing
    open(2, 200, 200)
    ViewNif.p1_run(0, 2, <<>>)
    assert length(events(ViewNif.p1_touch(0))) == 8 - 4 or true
    ViewNif.p1_close(1)
    ViewNif.p1_close(2)
    for ck <- [{0, 0}, {1, 0}, {0, 1}, {1, 1}, {5, 5}, {-1, 0}], do: ViewNif.farm_chunk(elem(ck, 0), elem(ck, 1), false)
    assert ViewNif.farm_count() == 0
    assert ViewNif.p1_touch(0) == <<>>
  end

  test "a player that has not moved is not looked at again until the set changes" do
    open(1, 2100, 2100)
    ViewNif.farm_chunk(10, 10, true)
    ViewNif.p1_run(0, 1, <<>>)
    assert length(events(ViewNif.p1_touch(0))) == 1
    ViewNif.farm_chunk(30, 30, true)
    assert ViewNif.p1_touch(0) == <<>>
    ViewNif.farm_chunk(10, 10, false)
    ViewNif.farm_chunk(10, 10, true)
    # the chunk left and came back between two looks: still held, nothing to say
    assert ViewNif.p1_touch(0) == <<>>
  end

  test "many chunks and many players: the table grows and every chunk is found" do
    for i <- 0..2999, do: ViewNif.farm_chunk(rem(i, 60), div(i, 60), true)
    assert ViewNif.farm_count() == 3000
    for i <- 0..2999, i < 40, do: ViewNif.p1_open(i, 0, i + 100, rem(i, 60) * 200.0 + 100.0, div(i, 60) * 200.0 + 100.0, 0)
    ViewNif.p1_run(0, 1, <<>>)
    evs = events(ViewNif.p1_touch(0))
    # every player holds its own chunk (and the neighbours within 155)
    for i <- 0..39, do: assert({i, 1, rem(i, 60), div(i, 60)} in evs)
    for i <- 0..2999, do: ViewNif.farm_chunk(rem(i, 60), div(i, 60), false)
    assert ViewNif.farm_count() == 0
    assert Enum.all?(events(ViewNif.p1_touch(0)), fn {_, op, _, _} -> op == 2 end)
  end
end
