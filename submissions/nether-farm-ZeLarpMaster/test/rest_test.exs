defmodule NetherFarm.RestTest do
  # The two C-side steps of the "rest" work, each against its own switch off:
  #  * rx_feed (and rx_drain's loop) with the prefetch pipeline (NF_RXPF) on and off give the same codes and declined blob
  #    on a mixed stream: known and unknown addresses, wrong session ids, acks, MOVEs, repeats, other kinds, odd lengths
  #  * sess_run with the group locking (NF_LOCKB) at 0, 1, 8 and 32 sends the same datagrams for the same world
  # Not async: the slots and the tables are shared.
  use ExUnit.Case, async: false

  import Bitwise

  alias NetherFarm.{Core, SendNif, Snapshot, ViewNif, Wire}

  @shard 11
  @slots 40_000..40_599

  setup do
    ViewNif.p1_reset()

    on_exit(fn ->
      for slot <- @slots, do: ViewNif.sess_close(slot)
      ViewNif.p1_reset()
    end)

    :ok
  end

  defp peer(n), do: {{10, 8, div(n, 250), rem(n, 250) + 1}, 20_000 + rem(n * 13, 40_000)}

  defp open_all(n) do
    for i <- 0..(n - 1) do
      slot = 40_000 + i
      :ok = ViewNif.sess_open(slot, slot + 1, SendNif.sockaddr(peer(i)), 1000 + i, 1)
      :ok = ViewNif.p1_open(slot, @shard, slot + 1, 100.0, 100.0, 0)
      assert ViewNif.rx_open(slot, @shard)
      :ok = ViewNif.rx_resume(<<slot::16-little, 1::32-little>>)
    end
  end

  defp entry({{a, b, c, d}, port}, data),
    do: <<a, b, c, d, port::16-big, byte_size(data)::16-little, data::binary>>

  # DATA datagram header (kind 5): session, ack, tick, rel_next, seg, nseg, nrel, then `rel`
  defp dgram(sid, nrel, rel),
    do: <<5, sid::32-little, 0::32-little, 7::32-little, 1::32-little, 0, 1, nrel::16-little, rel::binary>>

  defp move(sid, seq, dx, dy) do
    frame = <<13::16-little, 0x02, seq::32-little, dx::float-32-little, dy::float-32-little>>
    rel = <<seq::32-little, byte_size(frame)::16-little, frame::binary>>
    dgram(sid, 1, rel)
  end

  defp stream(n, count, seed) do
    :rand.seed(:exsss, {seed, 5, 9})

    for _ <- 1..count, into: <<>> do
      i = :rand.uniform(n + 20) - 1
      sid = if :rand.uniform(10) == 1, do: 7, else: 1000 + i

      data =
        case :rand.uniform(8) do
          1 -> dgram(sid, 0, <<>>)
          2 -> move(sid, :rand.uniform(3), 0.5, -0.5)
          3 -> move(sid, 1, 1.0, 0.0)
          4 -> <<9, 1, 2, 3>>
          5 -> dgram(sid, 2, <<0, 0, 0, 0>>)
          6 -> binary_part(move(sid, 1, 0.0, 1.0), 0, 30)
          _ -> dgram(sid, 0, <<>>)
        end

      entry(peer(i), data)
    end
  end

  test "rx_feed: the prefetch pipeline changes nothing" do
    n = 300
    was = ViewNif.view_rxpf(false)
    on_exit(fn -> ViewNif.view_rxpf(was) end)

    for seed <- 1..6, count <- [1, 3, 8, 9, 64, 700] do
      blob = stream(n, count, seed)

      results =
        for on <- [false, true] do
          ViewNif.view_rxpf(on)
          for slot <- @slots, do: ViewNif.sess_close(slot)
          ViewNif.p1_reset()
          open_all(n)
          {ViewNif.rx_feed(@shard, 5000, blob), for(i <- 0..(n - 1), do: ViewNif.rx_peek(40_000 + i))}
        end

      assert [a, b] = results
      assert a == b, "seed #{seed} count #{count}"
    end
  end

  # ------------------------------------------------------------------ sess_run

  defp f32(v), do: Core.f32(v)

  test "sess_run: group locking at 0, 1, 8 and 32 sends the same datagrams" do
    start_supervised!(Snapshot)
    was = ViewNif.sess_gso_enabled()
    on_exit(fn -> ViewNif.sess_set_gso(was) end)
    was_lockb = ViewNif.view_lockb(0)
    on_exit(fn -> ViewNif.view_lockb(was_lockb) end)

    n = 70

    runs =
      for lockb <- [0, 1, 8, 32] do
        ViewNif.view_lockb(lockb)
        ViewNif.reset()
        Snapshot.clear()
        # a fresh world with the same ids and places: the twin worlds' bytes are the same
        {:ok, tx} = :gen_udp.open(0, [{:inet_backend, :socket}, :binary, active: false, sndbuf: 1 <<< 24])
        {:ok, rx} = :gen_udp.open(0, [:binary, active: false, recbuf: 1 <<< 26])
        {:ok, port} = :inet.port(rx)
        addr = SendNif.sockaddr({{127, 0, 0, 1}, port})
        batch = ViewNif.sess_batch_new(1 <<< 20)

        players =
          for i <- 1..n do
            slot = ViewNif.slot_alloc(50_000 + i)
            %{id: 50_000 + i, slot: slot, x: f32(300.0 + rem(i, 9) * 11), y: f32(300.0 + div(i, 9) * 11)}
          end

        for p <- players do
          :ok = ViewNif.p1_open(p.slot, 3, p.id, p.x, p.y, 0)
          :ok = ViewNif.sess_open(p.slot, p.id, addr, 77_000 + p.slot, 1)
        end

        out =
          for tick <- 1..3 do
            Snapshot.publish(
              16,
              for p <- players do
                {Wire.state_record(p.id, p.x, p.y, 0), Snapshot.cell(p.x, p.y), p.slot, 1}
              end,
              tick
            )

            tables = List.to_tuple(for owner <- 0..15, do: Snapshot.build(owner))
            slots = IO.iodata_to_binary(for p <- players, do: <<p.slot::16-little>>)
            res = ViewNif.sess_run(batch, SendNif.fd(tx), tables, tick, slots, 0)
            {elem(res, 0), elem(res, 8), elem(res, 9), drain(rx, [])}
          end

        for p <- players do
          ViewNif.sess_close(p.slot)
        end

        :gen_udp.close(tx)
        :gen_udp.close(rx)
        # the same ids, slots and sids in every run: the datagrams (as a multiset per tick) are the same bytes
        for {dg, err, skip, pkts} <- out, do: {dg, err, skip, Enum.sort(pkts)}
      end

    [first | rest] = runs
    for r <- rest, do: assert(r == first)
    assert Enum.all?(first, fn {dg, 0, 0, pkts} -> dg > 0 and length(pkts) == dg end)
  end

  defp drain(rx, acc) do
    case :gen_udp.recv(rx, 0, 50) do
      {:ok, {_, _, d}} -> drain(rx, [d | acc])
      {:error, :timeout} -> acc
    end
  end
end
