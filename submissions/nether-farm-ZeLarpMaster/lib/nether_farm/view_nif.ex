defmodule NetherFarm.ViewNif do
  @moduledoc """
  The native view (`c_src/view_nif.c`; see there for the rules and the contract): the visible set of
  every viewer, kept between ticks, and the per-viewer view that reads it.

  The shared object is built by the `:view_nif` Mix compiler (see mix.exs) into the app's `priv/`,
  so `mix test`, `mix run` and `mix release` all have it.
  """
  @on_load :load

  @doc false
  def load do
    :nether_farm |> :code.priv_dir() |> :filename.join(~c"view_nif") |> :erlang.load_nif(0)
  end

  @doc """
  The view of the viewer in `slot` (player `id` at `(xi, yi)`, in 1/16 units) at `tick`:
  `{spans, total, bodies}`. `tables` is the 16-tuple of `{index, data}` binaries that
  `ViewNif.build/1` made, `events` whole frames to send first. Raises ArgumentError on any
  malformed input, and when another call is still working on the same viewer.
  """
  @spec view(tuple, non_neg_integer, pos_integer, integer, integer, non_neg_integer, [binary]) ::
          {[{pos_integer, binary}], non_neg_integer, [binary]}
  def view(_tables, _slot, _id, _xi, _yi, _tick, _events), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  Tell the NIF that the result of the `view/7` call of `tick` for `slot` was thrown away (its
  session update was lost: a phase 2 chunk that timed out, or a failure after the view). The
  viewer's next call takes that call back (its INFO and LEAVE frames were never queued) and
  surveys, so the client is sent what it is owed. May be called while that call is still running.
  """
  @spec view_lost(non_neg_integer, non_neg_integer) :: :ok
  def view_lost(_slot, _tick), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  Build strip `strip` (0..15) of the grid from the records of the tick `put_recs/2` was last called
  for: `{index, data}` (see c_src/view_nif.c for the layout). The 16 strips can be built in parallel.
  """
  @spec build(0..15) :: {binary, binary}
  def build(_strip), do: :erlang.nif_error(:nif_not_loaded)

  @doc "No players at all: every slot free, every table and viewer set empty. A world's start (and tests')."
  @spec reset() :: :ok
  def reset, do: :erlang.nif_error(:nif_not_loaded)

  @doc "A slot for the player `id` (a dense number below 65,536), or `:full`. Its viewer state starts empty. A freed slot is only handed out again 200 ticks (of `put_recs`) later: a viewer's set is a bitmap by slot."
  @spec slot_alloc(pos_integer) :: non_neg_integer | :full
  def slot_alloc(_id), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Free a slot: its records die at once and its viewer's set is forgotten; the slot is held back for 200 ticks. A free slot is fine."
  @spec slot_free(non_neg_integer) :: :ok
  def slot_free(_slot), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  The records of a tick, into the table of its parity: a list of tuples whose first element is the
  13-byte STATE record and the third the slot.
  """
  @spec put_recs(non_neg_integer, [tuple]) :: :ok
  def put_recs(_tick, _players), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The ids in the visible set of the viewer in `slot` (for tests)."
  @spec view_set(non_neg_integer) :: [non_neg_integer]
  def view_set(_slot), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Remember a player's INFO frame (at most 31 bytes) for the native view."
  @spec put_name(non_neg_integer, binary) :: :ok
  def put_name(_id, _frame), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Forget a player's INFO frame (a missing id is fine)."
  @spec drop_name(non_neg_integer) :: :ok
  def drop_name(_id), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The INFO frame stored for `id`, or nil (for tests; the view reads the table itself)."
  @spec name(non_neg_integer) :: binary | nil
  def name(_id), do: :erlang.nif_error(:nif_not_loaded)

  # ---------------------------------------------------------------- native sessions (c_src/sess_core.c)
  # The same shared object: the session state by slot and the phase 2 chunk. See sess_core.c for the
  # contract; `NetherFarm.Pool` and `NetherFarm.Shard` are the callers.

  @doc "A send batch (arena, mmsghdr, iovec and cmsg scratch) for `sess_run/6`; one process at a time."
  @spec sess_batch_new(pos_integer) :: reference
  def sess_batch_new(_arena_bytes), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The native session of the player `pid` in `slot` starts: peer `sockaddr`, session id `sid`, the next reliable message we expect `recv_next`."
  @spec sess_open(non_neg_integer, pos_integer, binary, non_neg_integer, non_neg_integer) :: :ok | :busy
  def sess_open(_slot, _pid, _sockaddr, _sid, _recv_next), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The session in `slot` ends (a free slot is fine)."
  @spec sess_close(non_neg_integer) :: :ok
  def sess_close(_slot), do: :erlang.nif_error(:nif_not_loaded)

  @doc "A DATA datagram arrived: the client acks every reliable message below `ack`, and we now expect `recv_next`."
  @spec sess_rx(non_neg_integer, non_neg_integer, non_neg_integer) :: :ok | :busy | :inactive
  def sess_rx(_slot, _ack, _recv_next), do: :erlang.nif_error(:nif_not_loaded)

  @doc "`sess_rx/3` for each 10-byte entry (slot u16, ack u32, recv_next u32, little endian), in order; an inactive or busy session is skipped."
  @spec sess_rx_batch(binary) :: :ok
  def sess_rx_batch(_entries), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Frames (whole, concatenated) to send reliably at the next `sess_run`, before the INFO and LEAVE frames."
  @spec sess_events(non_neg_integer, binary) :: :ok | :busy | :inactive
  def sess_events(_slot, _frames), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Entries of `<<slot::16-little, layer, move_seq::32-little>>`: what TICK_END says of each player."
  @spec sess_ctl(binary) :: :ok
  def sess_ctl(_entries), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  Phase 2 of a chunk of viewers (`slots`: u16 little-endian each) in one call: view, reliable queue,
  pack, and one flush on `fd`. Returns `{dgrams, dropped, errno, syscalls, msgs, view_us, pack_us,
  send_us, errors, skipped, dead_slots}` (the times only when `prof` is 1).
  """
  @spec sess_run(reference, integer, tuple, non_neg_integer, binary, 0 | 1) ::
          {non_neg_integer, non_neg_integer, integer, non_neg_integer, non_neg_integer, non_neg_integer, non_neg_integer,
           non_neg_integer, non_neg_integer, non_neg_integer, [non_neg_integer]}
  def sess_run(_batch, _fd, _tables, _tick, _slots, _prof), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  `n` tick numbers were skipped since the start: the 4-tick survey turns count the ticks that ran (NF_SKIP_PHASE).
  Only between ticks, when no view runs.
  """
  @spec view_skew(non_neg_integer) :: :ok
  def view_skew(_n), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Turn the NF_WSCAN survey variant on or off (tests); returns the previous setting."
  @spec view_wscan(boolean) :: boolean
  def view_wscan(_on), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Turn the fused end of the survey (NF_FUSE) on or off (tests); returns the previous setting."
  @spec view_fuse(boolean) :: boolean
  def view_fuse(_on), do: :erlang.nif_error(:nif_not_loaded)

  @doc "NF_PF at runtime (tests, benches): sess_run prefetches the next viewers' lines. Returns the previous value."
  @spec view_pf(boolean) :: boolean
  def view_pf(_on), do: :erlang.nif_error(:nif_not_loaded)

  @doc "NF_LOCKB at runtime (tests): sess_run locks this many viewers' sessions at once (0 = one at a time, the old loop). Returns the previous value."
  @spec view_lockb(0..32) :: 0..32
  def view_lockb(_n), do: :erlang.nif_error(:nif_not_loaded)

  @doc "NF_RXPF at runtime (tests): rx_drain/rx_feed prefetch the datagrams ahead. Returns the previous value."
  @spec view_rxpf(boolean) :: boolean
  def view_rxpf(_on), do: :erlang.nif_error(:nif_not_loaded)

  @doc "NF_CELLKEY at runtime (tests): the grid cell of a record is worked out when it is published. Set it right after reset/0."
  @spec view_cellkey(boolean) :: boolean
  def view_cellkey(_on), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  The same frames queued for every slot of `slots` (u16 little-endian each), in one call. Returns the slots that
  did not take them (busy or inactive; u16 each): the caller keeps the frames for those.
  """
  @spec sess_events_all(binary, binary) :: binary
  def sess_events_all(_slots, _frames), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  `{us, dgrams, cpu_us}` of the longest `sendmmsg` call among the `sess_run` calls (with `prof` 1) of this batch
  since the last read: its wall time, its datagrams and the thread's CPU time inside it. Resets the record.
  """
  @spec sess_maxcall(reference) :: {non_neg_integer, non_neg_integer, non_neg_integer}
  def sess_maxcall(_batch), do: :erlang.nif_error(:nif_not_loaded)

  @doc "A session's `{recv_next, next_seq, queued_bytes, [{seq, sent_tick | -1}], dead}` (for tests)."
  @spec sess_info(non_neg_integer) :: {non_neg_integer, non_neg_integer, non_neg_integer, [{non_neg_integer, integer}], boolean} | :busy
  def sess_info(_slot), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Take (`true`) or release (`false`) a session's lock, as a stale chunk would (for tests)."
  @spec sess_hold(non_neg_integer, boolean) :: :ok | :busy
  def sess_hold(_slot, _on), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Whether the session batches use UDP GSO (their own switch, apart from `SendNif`'s)."
  @spec sess_gso_enabled() :: boolean
  def sess_gso_enabled, do: :erlang.nif_error(:nif_not_loaded)

  @doc "Turn UDP GSO on or off for the session batches; returns the previous setting."
  @spec sess_set_gso(boolean) :: boolean
  def sess_set_gso(_on), do: :erlang.nif_error(:nif_not_loaded)

  # ---------------------------------------------------------------- native phase 1 (c_src/p1_core.c)
  # Position, direction, layer and move_seq of every player live in native memory by slot. One
  # `p1_run/3` per shard-tick applies the MOVEs, moves the players, writes their records and
  # TICK_END's layer and move_seq. See p1_core.c for the contract.

  @doc "The player `id` in `slot` joins shard `shard` at `(x, y)` (f32 values), born at tick `born`."
  @spec p1_open(non_neg_integer, non_neg_integer, pos_integer, float, float, non_neg_integer) :: :ok
  def p1_open(_slot, _shard, _id, _x, _y, _born), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The player in `slot` is gone (a free slot is fine)."
  @spec p1_close(non_neg_integer) :: :ok
  def p1_close(_slot), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  One tick of a shard's players: `moves` is `<<slot::16-little, seq::32-little, dx::float-32-little,
  dy::float-32-little>>` per MOVE message, in arrival order. Returns the shard's slots, u16 little-endian each.
  """
  @spec p1_run(non_neg_integer, non_neg_integer, binary) :: binary
  def p1_run(_shard, _tick, _moves), do: :erlang.nif_error(:nif_not_loaded)

  @doc "A LAYER message: set the layer if it is below 4 and the cell the player stands on allows it."
  @spec p1_layer(non_neg_integer, non_neg_integer) :: boolean
  def p1_layer(_slot, _layer), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The allowed-layers mask of each of the 400 x 400 cells (row-major, 160,000 bytes). The default is 1 everywhere."
  @spec p1_terrain(binary) :: :ok
  def p1_terrain(_masks), do: :erlang.nif_error(:nif_not_loaded)

  @doc "A native player's `{x, y, dx, dy, layer, move_seq, record, fresh, record_tick}` (for tests)."
  @spec p1_peek(non_neg_integer, non_neg_integer) :: tuple | :inactive
  def p1_peek(_slot, _tick), do: :erlang.nif_error(:nif_not_loaded)

  @doc "No native players at all and the default terrain (for tests)."
  @spec p1_reset() :: :ok
  def p1_reset, do: :erlang.nif_error(:nif_not_loaded)

  # ---------------------------------------------------------------- the farming layer's native part (c_src/p1_core.c)

  @doc "The core `flags` byte of the player in `slot`: `base` is bits 1-5 (rank, tool in hand), bit 0 (swinging) is set while the tick is below `swing_until`."
  @spec p1_set(non_neg_integer, non_neg_integer, integer) :: :ok
  def p1_set(_slot, _base, _swing_until), do: :erlang.nif_error(:nif_not_loaded)

  @doc "An accepted USE: the swing (flags bit 0) lasts until tick `until`; answers whether the player is within `r` of `(hx, hy)`."
  @spec p1_swing(non_neg_integer, integer, float, float, float) :: boolean
  def p1_swing(_slot, _until, _hx, _hy, _r), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The position `{x, y}` of the player in `slot` (f32 values), or `:inactive`."
  @spec p1_pos(non_neg_integer) :: {float, float} | :inactive
  def p1_pos(_slot), do: :erlang.nif_error(:nif_not_loaded)

  @doc "A chunk of tiles enters (`true`) or leaves (`false`) the set of chunks that hold tiles."
  @spec farm_chunk(integer, integer, boolean) :: :ok | :error
  def farm_chunk(_cx, _cy, _present), do: :erlang.nif_error(:nif_not_loaded)

  @doc "How many chunks are in the set."
  @spec farm_count() :: non_neg_integer
  def farm_count, do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  The farm chunks that came into (op 1, within 155 units) or left (op 2, past 170 units, or out of the
  set) the view of each player of `shard`: `<<slot::16-little, op, cx::32-signed-little, cy::32-signed-little>>`
  each. Empty, and nearly free, while no chunk holds tiles.
  """
  @spec p1_touch(non_neg_integer) :: binary
  def p1_touch(_shard), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The chunks the player in `slot` holds (`<<cx::32-signed-little, cy::32-signed-little>>` each); they are forgotten."
  @spec p1_held(non_neg_integer) :: binary
  def p1_held(_slot), do: :erlang.nif_error(:nif_not_loaded)

  # ---------------------------------------------------------------- the receive fast path (c_src/rx_core.c, NF_RXC=1)
  # The common datagrams of a joined client (an ack, or the one MOVE we expect next) are handled in C by
  # `rx_drain/5`; the others come back and `NetherFarm.Shard` handles them as before. See rx_core.c for who
  # owns a session's `recv_next` when.

  @doc "Register the joined player of `slot` (shard `shard`) with the fast path, its lane still Elixir's. `false`: not registered (C declines its datagrams)."
  @spec rx_open(non_neg_integer, non_neg_integer) :: boolean
  def rx_open(_slot, _shard), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Forget the fast path's table and slots of `shard` (a restarted shard process starts with no sessions)."
  @spec rx_reset(non_neg_integer) :: :ok
  def rx_reset(_shard), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The capacity of the calling thread's drain buffer (for tests)."
  @spec rx_outcap() :: non_neg_integer
  def rx_outcap, do: :erlang.nif_error(:nif_not_loaded)

  @doc "Entries of `<<slot::16-little, recv_next::32-little>>`: C takes the reliable lane of each of these sessions from `recv_next` (only those it had given back)."
  @spec rx_resume(binary) :: :ok
  def rx_resume(_entries), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The slots (u16 little-endian each) of the players of `shard` of which C handled no datagram since `cutoff` (monotonic ms)."
  @spec rx_idle(non_neg_integer, integer) :: binary
  def rx_idle(_shard, _cutoff), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  `SendNif.rx_drain/2` with the fast path of `shard`: returns `{count, blob, errno, handled, handle_ns}`.
  `count` datagrams were read, C handled `handled` of them (their sessions' last receive time is `now_ms`),
  and `blob` holds the others: `a, b, c, d, port::16, len::16-little, rn::32-little, data` each. `rn` is not 0
  on the datagram that gave a session's reliable lane back to Elixir: its `recv_next` is then `rn`.
  `handle_ns`: the time spent on the datagrams, without the reads (only when `prof` is 1).
  """
  @spec rx_drain(integer, pos_integer, non_neg_integer, integer, 0 | 1) ::
          {non_neg_integer, binary, integer, non_neg_integer, non_neg_integer}
  def rx_drain(_fd, _max, _shard, _now_ms, _prof), do: :erlang.nif_error(:nif_not_loaded)

  @doc "`rx_drain/5`'s step on the datagrams of `blob` (`SendNif.rx_drain/2`'s format), for tests: `{codes, declined}`, one code byte per datagram (0 MOVE handled, 1 ack handled, 2.. the decline reasons of rx_core.c)."
  @spec rx_feed(non_neg_integer, integer, binary) :: {binary, binary}
  def rx_feed(_shard, _now_ms, _blob), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The fast path's state of `slot`: `{recv_next, last_rx_ms | :never, slow, shard}`, or `:off` (for tests)."
  @spec rx_peek(non_neg_integer) :: {non_neg_integer, integer | :never, boolean, non_neg_integer} | :off
  def rx_peek(_slot), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The `{slot, session_id}` registered for the peer `sockaddr` on `shard`, or nil (for tests)."
  @spec rx_find(non_neg_integer, binary) :: {non_neg_integer, non_neg_integer} | nil
  def rx_find(_shard, _sockaddr), do: :erlang.nif_error(:nif_not_loaded)

  @doc "The address table of `shard`: `{capacity, count}` (for tests)."
  @spec rx_tab(non_neg_integer) :: {non_neg_integer, non_neg_integer}
  def rx_tab(_shard), do: :erlang.nif_error(:nif_not_loaded)
end
