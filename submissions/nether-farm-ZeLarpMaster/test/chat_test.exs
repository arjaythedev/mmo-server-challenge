defmodule NetherFarm.ChatTest do
  # Nearby chat over UDP against 16 real shards (the ticks run by the test): who hears, the rate, the repeat drop,
  # and the cleaning of what is said.
  use ExUnit.Case, async: false, parameterize: NetherFarm.FarmNet.modes()

  alias NetherFarm.{Chat, FarmNet, Wire}

  setup %{mode: mode}, do: {:ok, world: FarmNet.start_world(hotspot: {9000.0, 9000.0}, mode: mode)}

  defp heard(c), do: for({0xA7, <<from::32-little, n, t::binary-size(n)>>} <- c.log, do: {from, t})
  defp rejects(c), do: for({0x88, <<op, reason>>} <- c.log, do: {op, reason})

  defp place(w, shard, name, x, y) do
    c = FarmNet.connect(w, shard, name)
    FarmNet.teleport(c, x, y)
    c
  end

  defp speak(w, speaker, others, text, ticks \\ 3) do
    speaker = FarmNet.act(speaker, Wire.chat_frame(text))
    FarmNet.run(w, [speaker | others], ticks)
  end

  test "clean: control, bidi and zero-width characters go, spaces collapse, blank and bad UTF-8 are nothing" do
    assert Chat.clean("  hello \n\t  world  ") == "hello world"
    assert Chat.clean("a\u202Eb\u2066c\u200Bd\u200Ce\uFEFFf\u0007g") == "a b c d e f g"
    assert Chat.clean("\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\u200B\u200C\u200D") == ""
    assert Chat.clean("   \n ") == ""
    assert Chat.clean(<<0xFF, 0xFE>>) == ""
    assert Chat.clean("Ripe here. Thé 🌾") == "Ripe here. Thé 🌾"
  end

  test "a listener at 140 units hears, one at 200 does not, the speaker hears themselves", %{world: w} do
    s = place(w, 0, "speaker", 3000.0, 3000.0)
    near = place(w, 1, "near", 3140.0, 3000.0)
    far = place(w, 2, "far", 3000.0, 3200.0)
    FarmNet.tick(w, 6)
    [s, near, far] = speak(w, s, [near, far], "Good evening.")
    assert heard(s) == [{s.id, "Good evening."}]
    assert heard(near) == [{s.id, "Good evening."}]
    assert heard(far) == []
  end

  test "the text that is heard is the cleaned text", %{world: w} do
    s = place(w, 0, "speaker", 3000.0, 3000.0)
    FarmNet.tick(w, 4)
    [s] = speak(w, s, [], "  hi\u202E   there\u0007 ")
    assert heard(s) == [{s.id, "hi there"}]
  end

  test "one per 40 ticks (REJECT 43), a blank or a repeat is dropped without a word", %{world: w} do
    s = place(w, 0, "speaker", 3000.0, 3000.0)
    FarmNet.tick(w, 4)
    [s] = speak(w, s, [], "one", 2)
    s = FarmNet.clear(s)
    # too soon: refused, and it does not count as spoken
    [s] = speak(w, s, [], "two", 2)
    assert rejects(s) == [{0xA8, 43}] and heard(s) == []
    s = FarmNet.clear(s)
    FarmNet.tick(w, 45)
    # blank, then the same text again: nothing, and no reject
    [s] = speak(w, s, [], " \u200B ", 2)
    [s] = speak(w, s, [], "one", 2)
    assert heard(s) == [] and rejects(s) == []
    # a different text gets through
    [s] = speak(w, s, [], "three", 2)
    assert heard(s) == [{s.id, "three"}]
  end

  test "bad UTF-8 is dropped, not a disconnect", %{world: w} do
    s = place(w, 0, "speaker", 3000.0, 3000.0)
    FarmNet.tick(w, 4)
    [s] = speak(w, s, [], <<0xFF, 0xFE, 0xFD>>, 2)
    assert heard(s) == []
    FarmNet.tick(w, 45)
    [s] = speak(w, s, [], "still here", 2)
    assert heard(s) == [{s.id, "still here"}]
  end
end
