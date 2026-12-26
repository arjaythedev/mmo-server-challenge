defmodule NetherFarm.HsbTest do
  # NF_HSB: the HOTSPOT broadcast of a new period, the old way (every session's `events`, every session visited) and
  # the native way (one call per shard). A client must be sent the same frames in the same order either way.
  use ExUnit.Case, async: false, parameterize: for(hsb <- [false, true], m <- [:drain, :active], do: %{hsb: hsb, mode: m})

  alias NetherFarm.{FarmNet, Farm, ViewNif, Wire}

  setup %{hsb: hsb, mode: mode},
    do: {:ok, world: FarmNet.start_world(hotspot: {9000.0, 9000.0}, mode: mode, hsb: hsb)}

  # HOTSPOT and REJECT frames of a log, in order
  defp trace(c), do: for({op, p} <- c.log, op in [0x86, 0x88], do: {op, p})

  test "every player gets the new period's HOTSPOT once, ahead of what its own messages queue that tick", %{world: w, hsb: hsb} do
    a = FarmNet.connect(w, 0, "a")
    b = FarmNet.connect(w, 1, "b")
    c = FarmNet.connect(w, 2, "c")
    Farm.Clock.set(1196)
    FarmNet.tick(w, 3)
    [a, b, c] = Enum.map([a, b, c], &FarmNet.clear/1)
    # the jump tick is 1200: `a` asks for a layer that does not exist, so its REJECT is queued in the same phase 1
    a = FarmNet.act(a, Wire.layer_frame(1, 9))
    [a, b, c] = FarmNet.run(w, [a, b, c], 6)

    hot = {0x86, <<1200::32-little, 9000.0::float-32-little, 9000.0::float-32-little, NetherFarm.Core.hotspot_radius()::float-32-little>>}
    assert trace(b) == [hot], "hsb=#{hsb}"
    assert trace(c) == trace(b)
    assert trace(a) == [hot, {0x88, <<0x04, 16>>}], "hsb=#{hsb}"
  end

  test "a native queue that is not open refuses its slot, and nothing else" do
    slot = ViewNif.slot_alloc(777_001)
    ViewNif.sess_close(slot)
    on_exit(fn -> ViewNif.slot_free(slot) end)
    frame = Wire.hotspot(5, 1.0, 2.0, 30.0)
    assert ViewNif.sess_events_all(<<slot::16-little>>, frame) == <<slot::16-little>>
    assert ViewNif.sess_events_all(<<>>, frame) == <<>>
    assert_raise ArgumentError, fn -> ViewNif.sess_events_all(<<1>>, frame) end
    assert_raise ArgumentError, fn -> ViewNif.sess_events_all(<<slot::16-little>>, <<9, 0, 1>>) end
  end
end
