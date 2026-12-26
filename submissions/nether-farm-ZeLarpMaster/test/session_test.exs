defmodule NetherFarm.SessionTest do
  use ExUnit.Case, async: true

  alias NetherFarm.{Session, Wire}

  defp new, do: Session.new(1, {{127, 0, 0, 1}, 5000}, 9, 0)
  defp rel(seq, frames), do: {seq, IO.iodata_to_binary(frames)}

  test "reliable messages are delivered in order, once" do
    hello = Wire.hello_frame("a")
    mv = Wire.move_frame(1, 1.0, 0.0)
    use = Wire.use_frame(2)

    s = Session.on_data(new(), [rel(2, mv), rel(3, use)], 10)
    # 2 and 3 wait for 1
    assert s.inbox == [] and s.recv_next == 1 and map_size(s.ooo) == 2

    s = Session.on_data(s, [rel(1, hello)], 20)
    assert Enum.reverse(s.inbox) == [{:hello, "a"}, {:move, 1, 1.0, 0.0}, {:use, 2}]
    assert s.recv_next == 4 and s.ooo == %{}
    assert s.last_rx == 20

    # a resend of 2 changes nothing
    again = Session.on_data(s, [rel(2, mv)], 30)
    assert again.inbox == s.inbox and again.recv_next == 4
  end

  test "a malformed message marks the session dead" do
    s = Session.on_data(new(), [rel(1, <<1::16-little, 0x55>>)], 1)
    assert s.dead == :malformed
  end
end
