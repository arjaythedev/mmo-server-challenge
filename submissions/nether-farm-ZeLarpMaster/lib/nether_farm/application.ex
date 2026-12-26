defmodule NetherFarm.Application do
  @moduledoc false

  use Application

  alias NetherFarm.{Config, Coordinator, Shard, Snapshot, Terrain, ViewNif}

  @impl true
  def start(_type, _args) do
    port = Config.port()
    terrain = load_terrain(Config.terrain_path())
    # one line for the logs: whether run.sh's +stbt took effect (unbound = the box or the caller refused it)
    binds = :erlang.system_info(:scheduler_bindings) |> Tuple.to_list()

    IO.puts(
      :stderr,
      "schedulers: #{:erlang.system_info(:schedulers_online)} online, bind type " <>
        "#{:erlang.system_info(:scheduler_bind_type)}, on CPUs #{inspect(binds)}"
    )
    # slot 1: datagrams the kernel refused (send buffer full); slot 2: sends that failed for another
    # reason (errno); slots 3-5: datagrams sent, sendmmsg/sendto syscalls and messages (a UDP GSO message
    # is many datagrams); slot 6: viewers whose view failed; slot 7: viewers skipped (their session was busy). Summed over the shards, shown in the status line
    :persistent_term.put({NetherFarm, :drops}, :counters.new(7, [:write_concurrency]))

    # NF_RXDRAIN=1: slot 1 datagrams the shards drained, slot 2 the largest single drain (the status line reads and resets both)
    # NF_RXC=1: slot 3, those of them the C fast path handled
    if System.get_env("NF_RXDRAIN") == "1",
      do: :persistent_term.put({NetherFarm, :rx}, :atomics.new(if(System.get_env("NF_RXC") == "1", do: 3, else: 2), []))

    NetherFarm.Farm.Clock.start()
    NetherFarm.Farm.Offerings.start()

    shards =
      for i <- 0..(Config.shards() - 1) do
        Supervisor.child_spec({Shard, idx: i, port: port + i, terrain: terrain}, id: {Shard, i})
      end

    children =
      [Snapshot, NetherFarm.Pool, NetherFarm.Chat, NetherFarm.Announce] ++
        stripes(terrain) ++
        shards ++
        [{Coordinator, seed: Config.seed(), terrain: terrain}]

    Supervisor.start_link(children, strategy: :one_for_one, name: NetherFarm.Supervisor)
  end

  # the stripes follow the Blessing's path themselves (crops it lands on), from the coordinator's seed and terrain
  defp stripes(terrain) do
    for i <- 0..(NetherFarm.Farm.Stripe.count() - 1) do
      opts = [idx: i, seed: Config.seed(), terrain: terrain]
      Supervisor.child_spec({NetherFarm.Farm.Stripe, opts}, id: {NetherFarm.Farm.Stripe, i})
    end
  end

  # No map file: the open map, and the native movement keeps its default (layer 0 everywhere). A map
  # file is validated here (a bad one stops the boot, with every reason) and its masks go to the
  # native movement before any shard starts.
  defp load_terrain(nil), do: Terrain.open()

  defp load_terrain(path) do
    case Terrain.load(path) do
      {:ok, terrain} ->
        :ok = ViewNif.p1_terrain(Terrain.masks(terrain))
        IO.puts(:stderr, "terrain: #{path} (valid)")
        terrain

      {:error, reasons} ->
        raise "invalid terrain map:\n  " <> Enum.join(reasons, "\n  ")
    end
  end
end
