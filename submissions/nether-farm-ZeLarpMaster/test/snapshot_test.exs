defmodule NetherFarm.SnapshotTest do
  use ExUnit.Case, async: false

  alias NetherFarm.{Snapshot, ViewNif, Wire}

  @cols 1272 # 8-unit-wide cells (NF_CELL_W), 10176 units across
  @strip_cells 20 * @cols

  setup do
    start_supervised!(Snapshot)
    :ok
  end

  # [{id, slot, x, y}] allocated and named
  defp players(n) do
    :rand.seed(:exsss, {1, 2, 3})

    for _ <- 1..n do
      id = Snapshot.next_id()
      slot = ViewNif.slot_alloc(id)
      Snapshot.put_info(id, Wire.info(id, "p"))
      {id, slot, NetherFarm.Core.f32(:rand.uniform() * 600), NetherFarm.Core.f32(:rand.uniform() * 600)}
    end
  end

  defp publish(ps, tick, fresh \\ 0) do
    Snapshot.publish(
      16,
      for({id, slot, x, y} <- ps, do: {Wire.state_record(id, x, y, 0), Snapshot.cell(x, y), slot, fresh}),
      tick
    )
  end

  # every entry of the grid: {cell key, id, x, y, fresh, slot}, read back from the strips' index and data;
  # the records are checked to be the published ones, in the same order as the entries
  defp entries(tables) do
    for {{idx, data}, strip} <- Enum.with_index(Tuple.to_list(tables)),
        byte_size(data) > 0,
        n = div(byte_size(data), 19),
        <<starts::binary-size(4 * (@strip_cells + 1)), fresh_pref::binary>> = idx,
        starts = for(<<s::32-little <- starts>>, do: s),
        fresh_pref = for(<<s::32-little <- fresh_pref>>, do: s),
        true = List.last(starts) == n and List.last(fresh_pref) <= n,
        cell <- 0..(@strip_cells - 1),
        lo = Enum.at(starts, cell),
        hi = Enum.at(starts, cell + 1),
        i <- lo..(hi - 1)//1 do
      # position word (x in grid sixteenths, y from the row's top, fresh) and slot, then the record
      <<w::32-little, s::16-little>> = binary_part(data, 6 * i, 6)
      <<id::32-little, x::float-32-little, y::float-32-little, _flags>> = binary_part(data, 6 * n + 13 * i, 13)
      xi = Bitwise.band(w, 0x3FFFF) - 1024
      yi = (div(cell, @cols) * 16 + strip) * 512 + Bitwise.band(Bitwise.bsr(w, 18), 0x1FFF) - 1024
      fresh = Bitwise.bsr(w, 31)
      assert trunc(x * 16) == xi and trunc(y * 16) == yi
      row = div(cell, @cols)
      key = {(row * 16 + strip) * @cols + rem(cell, @cols), cell}
      {key, id, x, y, fresh, s}
    end
  end

  test "build puts every player in the 8 x 32 unit cell of its position, records in cell order" do
    ps = players(500)
    publish(ps, 100, 1)
    tables = List.to_tuple(for o <- 0..15, do: Snapshot.build(o))
    got = entries(tables)
    assert length(got) == 500

    by_id = Map.new(got, fn {key, id, x, y, fresh, s} -> {id, {key, x, y, fresh, s}} end)

    for {id, slot, x, y} <- ps do
      {{gcell, _}, gx, gy, 1, ^slot} = by_id[id]
      assert {gx, gy} == {x, y}
      assert gcell == trunc((y * 16 + 1024) / 512) * @cols + trunc((x * 16 + 1024) / 128)
    end

    # only the players published for the last tick are in the grid
    publish(Enum.take(ps, 100), 101, 0)
    assert length(entries(List.to_tuple(for o <- 0..15, do: Snapshot.build(o)))) == 100
  end

  test "fresh for the 4 ticks after joining" do
    assert Snapshot.fresh?(100, 100)
    assert Snapshot.fresh?(100, 103)
    refute Snapshot.fresh?(100, 104)
  end

  test "gone frees the slot at once and drops the name at the next clear" do
    [{id, slot, _, _} | _] = players(3)
    assert ViewNif.name(id) != nil
    Snapshot.gone(id, slot)
    # the slot is free now (and held back for a while, see the slot test in view_nif_test), the name stays until the tick is over
    assert ViewNif.slot_alloc(Snapshot.next_id()) != slot
    assert ViewNif.name(id) != nil
    Snapshot.clear()
    assert ViewNif.name(id) == nil
    assert :ets.lookup(:nf_names, id) == []
  end

  test "ids are unique and never 0" do
    ids = for _ <- 1..1000, do: Snapshot.next_id()
    assert ids == Enum.uniq(ids)
    assert 0 not in ids
  end
end
