defmodule NetherFarm.ViewSim do
  @moduledoc false
  # A world of players and a client model per player, for checking the rules of what a player sees
  # (docs/CORE.md, "What every player sees") over many ticks against the real Snapshot and ViewNif:
  #
  #   (a) everyone within 50 gets a position every tick, the tick they get there
  #   (b) everyone within 150 for 4 ticks in a row got a position in those ticks
  #   (c) no position is sent for a player beyond 155 (nor one that is not where the record says)
  #   (d) INFO comes before a player's first position, and again after a LEAVE; never twice in a row
  #   (e) a LEAVE arrives within 4 ticks of a player being beyond 155 (or gone) for 4 ticks
  #
  # `step(sim, lost: fun)` throws away the result of the view calls for which `fun.(viewer_id, tick)`
  # is `:after` (called, then reported lost) or `:before` (reported lost, then called: the worker
  # was late): the client gets nothing that tick, as if its session update were discarded. The
  # rules (a), (b) and (e) are not asked of that viewer for the 4 ticks after; (c) and (d) always.
  #
  # `skip(sim, n)` skips n tick numbers; with `phase: true` it tells the view (NF_SKIP_PHASE). `skew` is
  # what the view was told, and the 4 ticks of the rules above are counted in `tick - skew`.
  #
  # The Snapshot GenServer must be running (the test starts it). Players are `%{slot, x, y, dx, dy,
  # born, hist}`; clients, by player id, `%{known, last_rec}`.

  alias NetherFarm.{Core, Snapshot, ViewNif, Wire}

  defstruct tick: 100,
            skew: 0,
            players: %{},
            clients: %{},
            gone: %{},
            next_id: 1,
            stats: %{records: 0, infos: 0, leaves: 0}

  def new(opts \\ []), do: struct!(%__MODULE__{}, opts)

  @doc "A player joins at `(x, y)` walking in direction `(dx, dy)` (unit or zero); returns `{sim, id}`."
  def join(%__MODULE__{} = sim, x, y, dx \\ 0.0, dy \\ 0.0, opts \\ []) do
    id = sim.next_id
    slot = ViewNif.slot_alloc(id)
    true = is_integer(slot)
    Snapshot.put_info(id, Wire.info(id, "p#{id}"))
    x = Core.f32(x)
    y = Core.f32(y)
    p = %{slot: slot, x: x, y: y, dx: dx, dy: dy, born: phase(sim), hist: []}

    {%{
       sim
       | players: Map.put(sim.players, id, p),
         clients: if(opts[:viewer] == false, do: sim.clients, else: Map.put(sim.clients, id, new_client())),
         next_id: id + 1
     }, id}
  end

  @doc "A player disconnects."
  def leave(%__MODULE__{} = sim, id) do
    p = Map.fetch!(sim.players, id)
    Snapshot.gone(id, p.slot)

    %{
      sim
      | players: Map.delete(sim.players, id),
        clients: Map.delete(sim.clients, id),
        gone: Map.put(sim.gone, id, phase(sim))
    }
  end

  @doc "A player jumps to `(x, y)`: it is `fresh` again."
  def teleport(%__MODULE__{} = sim, id, x, y) do
    p = Map.fetch!(sim.players, id)
    put_in(sim.players[id], %{p | x: Core.f32(x), y: Core.f32(y), born: phase(sim)})
  end

  @doc "Skip `n` tick numbers, telling the view so (`phase: true`) or not."
  def skip(%__MODULE__{} = sim, n, opts \\ []) do
    skew = if opts[:phase], do: sim.skew + n, else: sim.skew
    :ok = ViewNif.view_skew(skew)
    %{sim | tick: sim.tick + n, skew: skew}
  end

  defp phase(sim), do: sim.tick - sim.skew

  defp new_client, do: %{known: MapSet.new(), last_rec: %{}, lost: -100}

  @doc "Move everyone, build the tick's snapshot, run every viewer's view and check the rules."
  def step(%__MODULE__{} = sim, opts \\ []) do
    tick = sim.tick
    phase = phase(sim)
    Snapshot.clear()

    players =
      Map.new(sim.players, fn {id, p} ->
        {x, y} =
          if p.dx == 0.0 and p.dy == 0.0,
            do: {p.x, p.y},
            else: {along(p.x, p.dx), along(p.y, p.dy)}

        {id, %{p | x: x, y: y, hist: Enum.take([{x, y} | p.hist], 4)}}
      end)

    pubs =
      for {id, p} <- players do
        {Wire.state_record(id, p.x, p.y, 0), Snapshot.cell(p.x, p.y), p.slot,
         if(Snapshot.fresh?(p.born, phase), do: 1, else: 0)}
      end

    Snapshot.publish(16, pubs, tick)
    tables = List.to_tuple(for owner <- 0..15, do: Snapshot.build(owner))
    sim = %{sim | players: players}

    clients =
      Map.new(sim.clients, fn {vid, client} ->
        v = Map.fetch!(players, vid)
        lost = if f = opts[:lost], do: f.(vid, tick)
        if lost == :before, do: ViewNif.view_lost(v.slot, tick)
        {spans, _total, bodies} = Snapshot.view_bodies(v.slot, vid, v.x, v.y, tick, tables, [])
        # (opts[:digest]) a running hash of every call's whole result, for comparing two runs byte for byte
        # (digest: :sorted) the same, blind to the order of the records and frames inside a call: the sets
        if opts[:digest] == :sorted,
          do: Process.put(:view_digest, :erlang.phash2({Process.get(:view_digest, 0), vid, sorted_view(spans, bodies)})),
          else: if(opts[:digest], do: Process.put(:view_digest, :erlang.phash2({Process.get(:view_digest, 0), vid, spans, bodies})))

        client =
          if lost do
            if lost == :after, do: ViewNif.view_lost(v.slot, tick)
            %{client | lost: phase}
          else
            apply_view(sim, vid, v, client, spans, bodies, phase)
          end

        if opts[:check] != false and lost == nil, do: check_windows(sim, vid, v, client, phase)
        {vid, client}
      end)

    %{sim | clients: clients, tick: tick + 1}
  end

  def run(sim, ticks, opts \\ []), do: Enum.reduce(1..ticks//1, sim, fn _, s -> step(s, opts) end)

  defp along(v, d), do: Core.f32(v + Core.f32(d * 5.0)) |> max(0.0) |> min(10_000.0)

  defp fail!(msg), do: raise(ExUnit.AssertionError, message: msg)

  defp dist(a, b), do: :math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y))

  # frames and records of one view, applied to the client model, with (c) and (d) checked on the way
  defp apply_view(sim, vid, v, client, spans, bodies, tick) do
    {infos, leaves} = parse_bodies(bodies)
    where = "viewer #{vid} at tick #{tick}"

    for id <- leaves,
        do:
          if(not MapSet.member?(client.known, id),
            do: fail!("#{where}: LEAVE for #{id}, never known")
          )

    known = Enum.reduce(leaves, client.known, &MapSet.delete(&2, &1))

    known =
      Enum.reduce(infos, known, fn id, k ->
        if MapSet.member?(k, id), do: fail!("#{where}: INFO for #{id} twice without a LEAVE")
        MapSet.put(k, id)
      end)

    recs =
      for {n, bin} <- spans,
          <<id::32-little, x::float-32-little, y::float-32-little, _f <- bin>>,
          do: {n, id, x, y}

    ids = for {_, id, _, _} <- recs, do: id
    if ids != Enum.uniq(ids), do: fail!("#{where}: a position sent twice")

    last_rec =
      Enum.reduce(recs, client.last_rec, fn {_n, id, x, y}, acc ->
        if id == vid, do: fail!("#{where}: its own position")

        s =
          Map.get(sim.players, id) ||
            fail!("#{where}: a position for #{id}, who is not in the game")

        d = dist(v, s)
        if d > 155, do: fail!("#{where}: position for #{id} at #{d}")

        if x != s.x or y != s.y,
          do: fail!("#{where}: position of #{id} is {#{x}, #{y}}, not {#{s.x}, #{s.y}}")

        if not MapSet.member?(known, id),
          do:
            fail!(
              "#{where}: position for #{id} before its INFO (d=#{d}, born #{s.born}, in set: #{id in ViewNif.view_set(v.slot)}, infos #{inspect(infos)}, leaves #{inspect(leaves)})"
            )

        Map.put(acc, id, tick)
      end)

    %{client | known: known, last_rec: last_rec}
  end

  # (a), (b), (e): who must have been sent, and who must have left, as of this tick
  defp check_windows(sim, vid, v, client, tick) do
    where = "viewer #{vid} at tick #{tick}"
    # a lost call costs the records it owed; the rules come back 4 ticks after it
    recovered = tick - client.lost > 4
    stable_v = length(v.hist) == 4 and recovered

    for {sid, s} <- sim.players, sid != vid do
      d = dist(v, s)

      if d <= 50 and recovered and Map.get(client.last_rec, sid) != tick,
        do: fail!("#{where}: #{sid} at #{d} (within 50) got no position")

      if d <= 150 and stable_v and length(s.hist) == 4 and tick - s.born >= 3 do
        all150 =
          Enum.all?(Enum.zip(v.hist, s.hist), fn {{vx, vy}, {sx, sy}} ->
            dist(%{x: vx, y: vy}, %{x: sx, y: sy}) <= 150
          end)

        got = Map.get(client.last_rec, sid, -100) >= tick - 3

        if all150 and not got,
          do:
            fail!(
              "#{where}: #{sid} within 150 for 4 ticks (now #{d}) and no position since tick #{Map.get(client.last_rec, sid)}"
            )
      end

      if stable_v and length(s.hist) == 4 and MapSet.member?(client.known, sid) do
        all155 =
          Enum.all?(Enum.zip(v.hist, s.hist), fn {{vx, vy}, {sx, sy}} ->
            dist(%{x: vx, y: vy}, %{x: sx, y: sy}) > 155
          end)

        if all155, do: fail!("#{where}: #{sid} beyond 155 for 4 ticks (now #{d}) and still known")
      end
    end

    for id <- client.known, not Map.has_key?(sim.players, id) do
      gone = Map.get(sim.gone, id, tick)

      if tick - gone >= 4 and recovered,
        do: fail!("#{where}: #{id} left the game at tick #{gone} and is still known")
    end

    :ok
  end

  # the records, the INFO frames and the LEAVE ids of one view call, each sorted
  defp sorted_view(spans, bodies) do
    recs = for {_n, bin} <- spans, <<r::binary-size(13) <- bin>>, do: r
    frames = Enum.flat_map(bodies, &split/1)
    infos = for <<0x84, _::binary>> = f <- frames, do: f
    leaves = for <<0x83, _tick::32-little, n::16-little, ids::binary-size(n * 4)>> <- frames, <<id::32-little <- ids>>, do: id
    {Enum.sort(recs), Enum.sort(infos), Enum.sort(leaves)}
  end

  @doc "The frames of reliable bodies: `{info ids, leave ids}` in order."
  def parse_bodies(bodies) do
    frames = Enum.flat_map(bodies, &split/1)

    Enum.reduce(frames, {[], []}, fn
      <<0x84, id::32-little, _::binary>>, {i, l} ->
        {i ++ [id], l}

      <<0x83, _tick::32-little, n::16-little, ids::binary-size(n * 4)>>, {i, l} ->
        {i, l ++ for(<<id::32-little <- ids>>, do: id)}
    end)
  end

  defp split(<<>>), do: []

  defp split(<<len::16-little, rest::binary>>) do
    <<f::binary-size(^len), more::binary>> = rest
    [f | split(more)]
  end
end
