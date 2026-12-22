defmodule NetherFarm.SendNif do
  @moduledoc """
  The native pack and send of one viewer's tick (`c_src/send_nif.c`); see there for the contract.
  `NetherFarm.Wire.pack_tick_spans/7` is the Elixir reference `pack/7` must match byte for byte.

  Built by the `:view_nif` Mix compiler (see mix.exs) into the app's `priv/`.
  """
  @on_load :load

  @doc false
  def load do
    :nether_farm |> :code.priv_dir() |> :filename.join(~c"send_nif") |> :erlang.load_nif(0)
  end

  @doc """
  The file descriptor of a `gen_udp` socket opened with `inet_backend: :socket`. (`:inet.getfd/1`
  crashes for that backend on OTP 29: it hands the whole socket handle to `:socket.getopt/2`.)
  """
  def fd({:"$inet", _mod, {_pid, sock}}) do
    {:ok, fd} = :socket.getopt(sock, {:otp, :fd})
    fd
  end

  @doc "A `struct sockaddr_in` (16 bytes, Linux) for an IPv4 `{ip, port}`; `nil` for anything else."
  def sockaddr({{a, b, c, d}, port}) when port in 0..65535, do: <<2::native-16, port::16-big, a, b, c, d, 0::64>>
  def sockaddr(_), do: nil

  @doc """
  Pack the datagrams of one tick and `sendto(2)` each on `fd`, in one call. Returns
  `{datagrams, dropped, errno}`: `dropped` counts those the kernel refused for lack of buffer
  (never retried), `errno` is the last other send error or 0.
  """
  @spec send(integer, binary, integer, integer, integer, integer, [{integer, binary}], [{non_neg_integer, binary}], binary) ::
          {non_neg_integer, non_neg_integer, integer}
  def send(_fd, _sockaddr, _session, _ack, _tick, _rel_next, _rels, _spans, _tick_end), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Same arguments as `Wire.pack_tick_spans/7`; returns the datagrams as binaries."
  @spec pack(integer, integer, integer, integer, [{integer, binary}], [{non_neg_integer, binary}], binary) :: [binary]
  def pack(_session, _ack, _tick, _rel_next, _rels, _spans, _tick_end), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  A send batch: the scratch (datagram arena, mmsghdr, iovec, cmsg arrays) of one worker, allocated
  once. Only one process may use a batch. `arena_bytes` is the arena's size (it grows by itself if a
  single viewer needs more).
  """
  @spec batch_new(pos_integer) :: reference
  def batch_new(_arena_bytes), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  Pack one viewer's datagrams (the bytes of `pack/7`) into the batch, to be sent to `sockaddr` on
  `fd` by the next flush. The batch flushes itself when its scratch is full or the fd changes.
  With UDP GSO the viewer's equal-size datagrams leave as one message (the short one with TICK_END
  as its last segment), the others as plain messages.
  """
  @spec batch_add(reference, integer, binary, integer, integer, integer, integer, [{integer, binary}], [{non_neg_integer, binary}], binary) :: :ok
  def batch_add(_batch, _fd, _sockaddr, _session, _ack, _tick, _rel_next, _rels, _spans, _tick_end),
    do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  Send what the batch holds with `sendmmsg(2)`. Returns `{datagrams, dropped, errno, syscalls,
  messages}` for everything added since the last flush: `dropped` counts the datagrams the kernel
  refused for lack of buffer (EAGAIN, ENOBUFS; never retried), `errno` is the last other error or 0.
  """
  @spec batch_flush(reference) :: {non_neg_integer, non_neg_integer, integer, non_neg_integer, non_neg_integer}
  def batch_flush(_batch), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Whether the batches use UDP GSO now (env `NF_GSO=0` at startup, or a kernel that refused it, turn it off)."
  @spec gso_enabled() :: boolean
  def gso_enabled, do: :erlang.nif_error(:nif_not_loaded)

  @doc "Messages per `sendmmsg(2)` call (env `NF_VLEN`, 1..1024, read when the NIF loads; default 1024)."
  @spec vlen() :: pos_integer
  def vlen, do: :erlang.nif_error(:nif_not_loaded)

  @doc "Set the messages per `sendmmsg(2)` call (tests, benchmarks; 1..1024); returns the previous value."
  @spec set_vlen(pos_integer) :: pos_integer
  def set_vlen(_n), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  `setsockopt(IP_MTU_DISCOVER)` on `fd` (`2` = `IP_PMTUDISC_DO`: DF set, so the kernel skips the hashed
  IP id of each datagram), or with `-1` only read it. Returns what `getsockopt` reads back.
  """
  @spec mtu_discover(integer, integer) :: {:ok, integer} | {:error, integer}
  def mtu_discover(_fd, _value), do: :erlang.nif_error(:nif_not_loaded)

  @doc "Turn UDP GSO on or off for all batches (tests, benchmarks); returns the previous setting."
  @spec set_gso(boolean) :: boolean
  def set_gso(_on), do: :erlang.nif_error(:nif_not_loaded)

  @doc """
  Read the datagrams waiting on the non-blocking socket `fd` (`recvmmsg(2)`, at most `max`, 1..65536).
  Returns `{count, blob, errno}`: `blob` holds, per datagram, `a, b, c, d` (IPv4 source), the port as
  16 bits big endian, the length as 16 bits little endian and the bytes (cut at 2,048). `errno` is 0
  unless a read error stopped the loop (an empty queue is not an error).
  """
  @spec rx_drain(integer, pos_integer) :: {non_neg_integer, binary, integer}
  def rx_drain(_fd, _max), do: :erlang.nif_error(:nif_not_loaded)
end
