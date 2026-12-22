defmodule NetherFarm.ViewNifTest do
  use ExUnit.Case, async: false

  import Bitwise
  alias NetherFarm.{ViewNif, Wire}

  describe "the names table" do
    test "put, read, overwrite, drop" do
      assert ViewNif.name(900_001) == nil
      frame = Wire.info(900_001, "farmer")
      assert :ok = ViewNif.put_name(900_001, frame)
      assert ViewNif.name(900_001) == frame
      assert :ok = ViewNif.drop_name(900_001)
      assert ViewNif.name(900_001) == nil
      # a missing id, and a page that was never allocated, drop quietly
      assert :ok = ViewNif.drop_name(900_001)
      assert :ok = ViewNif.drop_name(0xFFFFFFFF)
      assert ViewNif.name(0xFFFFFFFF) == nil
    end

    test "ids across pages, the longest real frame, the edges" do
      long = Wire.info(1, String.duplicate("n", 16))
      assert byte_size(long) == 24

      for id <- [0, 1, 65_535, 65_536, 131_071, 1_000_000, 0xFFFF0000, 0xFFFFFFFF] do
        f = Wire.info(id, "p#{rem(id, 97)}")
        assert :ok = ViewNif.put_name(id, f)
        assert ViewNif.name(id) == f
      end

      assert :ok = ViewNif.put_name(777_777, long)
      assert ViewNif.name(777_777) == long
      assert ViewNif.name(777_776) == nil
      assert ViewNif.name(777_778) == nil
      assert :ok = ViewNif.put_name(777_777, <<0::248>>)
      assert ViewNif.name(777_777) == <<0::248>>
    end

    test "rejects what it can't hold" do
      assert_raise ArgumentError, fn -> ViewNif.put_name(5, <<0::256>>) end
      assert_raise ArgumentError, fn -> ViewNif.put_name(5, <<>>) end
      assert_raise ArgumentError, fn -> ViewNif.put_name(5, "x" |> String.to_charlist()) end
      assert_raise ArgumentError, fn -> ViewNif.put_name(-1, "x") end
      assert_raise ArgumentError, fn -> ViewNif.put_name(0x100000000, "x") end
      assert_raise ArgumentError, fn -> ViewNif.put_name(:a, "x") end
      assert_raise ArgumentError, fn -> ViewNif.drop_name(-1) end
      assert_raise ArgumentError, fn -> ViewNif.name("x") end
    end

    test "readers racing writers and drops only ever see whole frames or nil" do
      stable = for id <- 2_000_000..2_000_049, do: {id, Wire.info(id, "stable#{id}")}
      for {id, f} <- stable, do: ViewNif.put_name(id, f)

      churn = fn base ->
        Task.async(fn ->
          for round <- 1..3000, id <- base..(base + 20) do
            f = Wire.info(id, "c#{id}")
            ViewNif.put_name(id, f)
            if rem(round, 2) == 0, do: ViewNif.drop_name(id)
          end
        end)
      end

      readers =
        for r <- 1..4 do
          Task.async(fn ->
            for _ <- 1..3000, {id, f} <- stable, do: assert(ViewNif.name(id) == f)

            for _ <- 1..3000, id <- 2_100_000..2_100_040 do
              case ViewNif.name(id) do
                nil -> :ok
                f -> assert f == Wire.info(id, "c#{id}")
              end
            end

            r
          end)
        end

      writers = [churn.(2_100_000), churn.(2_100_021)]
      assert Enum.sort(Task.await_many(readers, 60_000)) == [1, 2, 3, 4]
      Task.await_many(writers, 60_000)
    end
  end

  describe "view/7 on malformed input" do
    alias NetherFarm.{Core, Snapshot}

    setup do
      start_supervised!(Snapshot)
      :ok
    end

    # a small crowd around (300, 300), published for `tick`; the first is the viewer (slot and id returned)
    defp world(tick \\ 100) do
      :rand.seed(:exsss, {3, 1, 4})

      ps =
        for _ <- 1..260 do
          id = Snapshot.next_id()
          slot = ViewNif.slot_alloc(id)
          Snapshot.put_info(id, Wire.info(id, "p#{id}"))
          x = Core.f32(150 + :rand.uniform() * 300)
          y = Core.f32(150 + :rand.uniform() * 300)
          {id, slot, x, y}
        end

      Snapshot.publish(
        16,
        for(
          {id, slot, x, y} <- ps,
          do: {Wire.state_record(id, x, y, 0), Snapshot.cell(x, y), slot, 0}
        ),
        tick
      )

      {List.to_tuple(for(o <- 0..15, do: Snapshot.build(o))), ps}
    end

    defp view(tables, {id, slot, _, _}, events \\ []),
      do: ViewNif.view(tables, slot, id, 300 * 16, 300 * 16, 100, events)

    test "a good call works" do
      {tables, [v | _]} = world()
      assert {[{k, bin}], total, [_ | _]} = view(tables, v)
      assert total == k and byte_size(bin) == 13 * k and total > 50
    end

    test "arguments of the wrong shape" do
      {tables, [{id, slot, _, _} | _]} = world()
      v = fn args -> apply(ViewNif, :view, args) end
      ok = [tables, slot, id, 4800, 4800, 100, []]
      assert {_, _, _} = v.(ok)

      bad = [
        List.replace_at(ok, 0, {}),
        List.replace_at(ok, 0, :tables),
        List.replace_at(ok, 0, Tuple.delete_at(tables, 15)),
        List.replace_at(ok, 0, Tuple.insert_at(tables, 16, {"", ""})),
        List.replace_at(ok, 0, List.to_tuple(List.duplicate(:nope, 16))),
        List.replace_at(ok, 0, List.to_tuple(List.duplicate({"", "", ""}, 16))),
        List.replace_at(ok, 0, List.to_tuple(List.duplicate({:a, "x"}, 16))),
        List.replace_at(ok, 0, List.to_tuple(List.duplicate({"x", :a}, 16))),
        List.replace_at(ok, 0, List.to_tuple(List.duplicate({~c"x", "x"}, 16))),
        List.replace_at(ok, 1, 65_536),
        List.replace_at(ok, 1, -1),
        List.replace_at(ok, 1, :x),
        List.replace_at(ok, 2, 0),
        List.replace_at(ok, 2, 1 <<< 33),
        List.replace_at(ok, 2, nil),
        List.replace_at(ok, 3, nil),
        List.replace_at(ok, 4, nil),
        List.replace_at(ok, 3, 1.0),
        List.replace_at(ok, 5, 1.0),
        List.replace_at(ok, 5, -1),
        List.replace_at(ok, 5, nil),
        List.replace_at(ok, 3, 1 <<< 40),
        List.replace_at(ok, 4, -(1 <<< 40)),
        List.replace_at(ok, 3, 1 <<< 70),
        List.replace_at(ok, 4, -(1 <<< 28)),
        List.replace_at(ok, 6, :x),
        List.replace_at(ok, 6, [:a]),
        List.replace_at(ok, 6, ["a" | "b"]),
        List.replace_at(ok, 6, [~c"ab"])
      ]

      for args <- bad do
        result =
          try do
            v.(args)
          rescue
            ArgumentError -> :badarg
          end

        assert result == :badarg, "no ArgumentError for #{inspect(args, limit: 6)}"
      end

      # a viewer far outside the grid sees nothing
      assert {[], 0, _} = ViewNif.view(tables, slot, id, 0, -20_000_000, 100, [])
    end

    test "events go first, in order" do
      {tables, [v | _]} = world()
      {_, _, bodies} = view(tables, v, [<<2, 0, 0x86, 1>>, <<2, 0, 0x81, 2>>])
      assert <<2, 0, 0x86, 1, 2, 0, 0x81, 2, _::binary>> = hd(bodies)
    end

    test "tick, slots and ids at their limits" do
      {tables, _} = world()
      assert {_, _, _} = ViewNif.view(tables, 65_535, 0xFFFFFFFF, 4800, 4800, 0xFFFFFFFFFF, [])
      assert_raise ArgumentError, fn -> ViewNif.slot_alloc(0) end
      assert_raise ArgumentError, fn -> ViewNif.slot_free(65_536) end
      assert_raise ArgumentError, fn -> ViewNif.put_recs(1, [{"short", 1, 1, 0}]) end
      assert_raise ArgumentError, fn -> ViewNif.put_recs(1, [{<<0::104>>, 1, 70_000, 0}]) end
      assert_raise ArgumentError, fn -> ViewNif.put_recs(1, [{<<0::104>>, 1}]) end
      assert_raise ArgumentError, fn -> ViewNif.put_recs(1, :x) end
      assert :ok = ViewNif.slot_free(65_535)
      assert :ok = ViewNif.slot_free(65_535)
    end

    test "slots are dense, held back for 200 ticks after a free, then reused, and a free slot is fine" do
      ViewNif.reset()
      a = ViewNif.slot_alloc(900_001)
      b = ViewNif.slot_alloc(900_002)
      assert a != b
      ViewNif.put_recs(1000, [])
      assert :ok = ViewNif.slot_free(a)
      assert :ok = ViewNif.slot_free(a)
      # held back: the next player gets a new slot, however many tick pass short of 200
      c = ViewNif.slot_alloc(900_003)
      assert c not in [a, b]
      ViewNif.put_recs(1199, [])
      d = ViewNif.slot_alloc(900_004)
      assert d not in [a, b, c]
      ViewNif.put_recs(1200, [])
      assert ViewNif.slot_alloc(900_005) == a
      # the queue is first in, first out
      assert :ok = ViewNif.slot_free(b)
      assert :ok = ViewNif.slot_free(c)
      ViewNif.put_recs(1400, [])
      assert ViewNif.slot_alloc(900_006) == b
      assert ViewNif.slot_alloc(900_007) == c
      ViewNif.reset()
    end

    test "a bad table: short index, short data, wild counts" do
      {tables, [{id, slot, _, _} | _]} = world()
      {idx, data} = elem(tables, 0)
      all = fn t -> List.duplicate(t, 16) |> List.to_tuple() end
      call = fn t -> ViewNif.view(t, slot, id, 4800, 4800, 100, []) end

      # an empty strip is fine; one that is not what `build` makes is not
      assert {[], 0, []} = call.(all.({<<>>, <<>>}))
      assert_raise ArgumentError, fn -> call.(all.({binary_part(idx, 0, 12 * 5), data})) end
      assert_raise ArgumentError, fn -> call.(all.({idx, <<>>})) end
      assert_raise ArgumentError, fn -> call.(all.({<<>>, data})) end

      assert_raise ArgumentError, fn ->
        call.(all.({idx, binary_part(data, 0, div(byte_size(data), 2))}))
      end

      assert_raise ArgumentError, fn -> call.(all.({idx, data <> <<0>>})) end
      assert_raise ArgumentError, fn -> call.(all.({idx <> <<0>>, data})) end
    end

    test "random corruption never crashes the VM" do
      {tables, [{id, slot, _, _} | _]} = world()
      :rand.seed(:exsss, {9, 9, 9})

      corrupt = fn
        <<>> ->
          <<>>

        bin ->
          size = byte_size(bin)

          Enum.reduce(1..:rand.uniform(6), bin, fn _, b ->
            pos = :rand.uniform(max(size, 1)) - 1
            <<pre::binary-size(^pos), _, post::binary>> = b
            <<pre::binary, :rand.uniform(256) - 1, post::binary>>
          end)
      end

      for round <- 1..String.to_integer(System.get_env("FUZZ", "4000")) do
        i = :rand.uniform(16) - 1
        {idx, data} = elem(tables, i)

        t =
          case :rand.uniform(3) do
            1 -> {corrupt.(idx), data}
            2 -> {idx, corrupt.(data)}
            _ -> {corrupt.(idx), corrupt.(data)}
          end

        # the viewer's set is whatever the corruption made it; sometimes its slot is freed and reused
        if rem(round, 50) == 0, do: ViewNif.slot_free(slot) && ViewNif.slot_alloc(id)
        vx = 3000 + :rand.uniform(3600)

        try do
          ViewNif.view(put_elem(tables, i, t), slot, id, vx, vx, 100 + rem(round, 9), [])
        rescue
          ArgumentError -> :ok
        end
      end

      # and the good tables still work afterwards
      assert {_, _, _} = ViewNif.view(tables, slot, id, 4800, 4800, 200, [])
    end

    test "random corruption of the record table and the slots" do
      {tables, ps} = world()
      :rand.seed(:exsss, {1, 1, 9})

      for round <- 1..String.to_integer(System.get_env("FUZZ", "4000")) do
        {id, slot, _, _} = Enum.random(ps)
        junk = for _ <- 1..13, into: <<>>, do: <<:rand.uniform(256) - 1>>
        ViewNif.put_recs(100 + rem(round, 2), [{junk, 0, Enum.random(ps) |> elem(1), 0}])

        try do
          ViewNif.view(tables, slot, id, 4800, 4800, 100 + rem(round, 7), [])
        rescue
          ArgumentError -> :ok
        end
      end
    end

    test "an INFO with no name is skipped (a slow phase 2 raced the next tick's clear)" do
      {tables, [{id, slot, _, _} | _]} = world()
      {_, _, bodies} = ViewNif.view(tables, slot, id, 4800, 4800, 100, [])
      {infos, []} = NetherFarm.ViewSim.parse_bodies(bodies)
      assert infos != []
      # a second viewer (a fresh set) asks again, with one name gone
      ViewNif.drop_name(hd(infos))
      id2 = Snapshot.next_id()
      slot2 = ViewNif.slot_alloc(id2)
      {_, _, bodies2} = ViewNif.view(tables, slot2, id2, 4800, 4800, 100, [])
      {infos2, []} = NetherFarm.ViewSim.parse_bodies(bodies2)
      refute hd(infos) in infos2
    end
  end
end
