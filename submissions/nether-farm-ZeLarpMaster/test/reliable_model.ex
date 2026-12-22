defmodule NetherFarm.ReliableModel do
  @moduledoc false
  # The sending half of the reliable lane as it was in Elixir (`Session.enqueue_bodies/2`, `due/2`
  # and the ack), kept as the model that the native session (`c_src/sess_core.c`) is tested against.
  # Messages are numbered from 1, resent every 5 ticks until the client acks them (`seq < ack`),
  # and a session past 512 KB of unacked bytes is dead (and nothing more is queued for it).

  @max_backlog 512 * 1024
  @resend_ticks 5

  defstruct next_seq: 1, out: [], out_bytes: 0, dead: false

  def new, do: %__MODULE__{}

  def ack(%__MODULE__{out: out} = s, ack) do
    {acked, rest} = Enum.split_while(out, fn {seq, _, _} -> seq < ack end)
    freed = Enum.reduce(acked, 0, fn {_, body, _}, n -> n + byte_size(body) end)
    %{s | out: rest, out_bytes: s.out_bytes - freed}
  end

  def enqueue_bodies(%__MODULE__{} = s, bodies) do
    Enum.reduce(bodies, s, fn body, s ->
      if s.dead do
        s
      else
        s = %{
          s
          | out: s.out ++ [{s.next_seq, body, nil}],
            next_seq: s.next_seq + 1,
            out_bytes: s.out_bytes + byte_size(body)
        }

        if s.out_bytes > @max_backlog, do: %{s | dead: true}, else: s
      end
    end)
  end

  def due(%__MODULE__{out: out} = s, tick) do
    {rels, out} =
      Enum.map_reduce(out, [], fn {seq, body, sent} = m, acc ->
        if sent == nil or tick - sent >= @resend_ticks do
          {[{seq, body}], [{seq, body, tick} | acc]}
        else
          {[], [m | acc]}
        end
      end)

    {Enum.concat(rels), %{s | out: Enum.reverse(out)}}
  end
end
