defmodule NetherFarm.Session do
  @moduledoc """
  One client's connection: the receiving half of the reliable lane, plus the player once HELLO has
  been processed. Pure data and functions; a `NetherFarm.Shard` owns the sessions of its port.

  Inbound reliable messages are delivered in order, parsed on arrival, and their game messages wait
  in `inbox` until the shard applies them at the start of the next tick. The sending half (the
  numbered messages, their resends every 5 ticks until acked, the datagrams of a tick) lives in
  native memory by the player's slot once it has joined: see `c_src/sess_core.c`. `events` are the
  frames queued for the client; the shard hands them to the native session at the end of phase 1.
  """

  alias NetherFarm.Wire

  # keep at most this many out-of-order inbound messages
  @max_ooo 64

  defstruct [
    :id,
    :addr,
    # the address as a struct sockaddr_in for the native send (NetherFarm.SendNif.sockaddr/1)
    :sockaddr,
    :nonce,
    :connected_at,
    :last_rx,
    :player,
    recv_next: 1,
    ooo: %{},
    # parsed client messages not yet applied (newest first)
    inbox: [],
    # frames to send reliably this tick (newest first)
    events: [],
    # nil while alive, else why the shard must drop it
    dead: nil
  ]

  def new(id, addr, nonce, now) do
    %__MODULE__{id: id, addr: addr, sockaddr: NetherFarm.SendNif.sockaddr(addr), nonce: nonce, connected_at: now, last_rx: now}
  end

  @doc """
  A DATA datagram arrived with the reliable messages `rels`. (Its ack is the native session's:
  `ViewNif.sess_rx/3` takes it together with the `recv_next` this returns.)
  """
  def on_data(%__MODULE__{} = s, rels, now) do
    Enum.reduce(rels, %{s | last_rx: now}, &receive_rel/2)
  end

  defp receive_rel({seq, body}, %__MODULE__{recv_next: recv_next} = s) do
    cond do
      seq < recv_next ->
        s

      seq == recv_next ->
        s |> deliver(body) |> drain_ooo()

      map_size(s.ooo) < @max_ooo ->
        %{s | ooo: Map.put_new(s.ooo, seq, body)}

      true ->
        s
    end
  end

  defp drain_ooo(%__MODULE__{recv_next: n, ooo: ooo} = s) do
    case Map.pop(ooo, n) do
      {nil, _} -> s
      {body, ooo} -> drain_ooo(deliver(%{s | ooo: ooo}, body))
    end
  end

  defp deliver(%__MODULE__{} = s, body) do
    s = %{s | recv_next: s.recv_next + 1}

    case Wire.parse_frames(body) do
      {:ok, msgs} -> %{s | inbox: Enum.reverse(msgs, s.inbox)}
      :error -> %{s | dead: :malformed}
    end
  end
end
