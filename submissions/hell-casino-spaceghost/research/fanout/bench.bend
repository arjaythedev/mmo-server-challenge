import Base
import ./codec.bend as Codec

# One leaf encodes 32 selected neighbors, half near, with four optional flags.
# Its bytes cross back to the host for a checksum, including on the GPU path.
type Packets is Type:
  Leaf{bytes: List<U32>}
  Branch{left: Packets, right: Packets}

def scramble(x: U32) -> U32:
  (x * 1664525 + 1013904223 : U32)

def fixture(count: Nat, +index: U32, seed: U32) -> +List<Codec.Position>:
  match count:
    case 0n:
      Nil{}
    case 1n+rest:
      +x = scramble(seed)
      +y = scramble(x)
      flag = Bool.pick(U32, U32.is_zero((index .&. 7 : U32)), 5, 0)
      px = (4096.0 + U32.to_f32(((x >> 8n) .&. 262143 : U32)) / 1024.0 : F32)
      py = (4864.0 + U32.to_f32(((y >> 8n) .&. 262143 : U32)) / 1024.0 : F32)
      row = {Codec.Position{px, py, flag} : Codec.Position}
      row <> fixture(rest, (index + 1 : U32), y)

def raw_rows(rows: +List<Codec.Position>, +id: U32) -> List<U32>:
  match rows:
    case Nil{}:
      Nil{}
    case Codec.Position{x, y, flags} <> rest:
      tail = {flags <> raw_rows(rest, (id + 1 : U32)) : List<U32>}
      Codec.prepend_u32(id, Codec.prepend_u32(F32.bits(x), Codec.prepend_u32(F32.bits(y), tail)))

def encode_leaf(compact: Bool, rows: +List<Codec.Position>, tick: U32, +block: U32) -> List<U32>:
  match compact:
    case True{}:
      local_rows = Codec.prepare(rows, 4096.0, 4864.0)
      Codec.encode(local_rows, tick, block, 1, 4294967295, 1431655765, 16843009)
    case False{}:
      # A v1 STATE frame. 423 bytes follow the little-endian length.
      167 <> 1 <> 130 <> Codec.prepend_u32(tick, 32 <> 0 <> raw_rows(rows, (block * 32 : U32)))

def encode_tree(+depth: Nat, +compact: Bool, +tick: U32, +block: U32) -> Packets:
  match depth:
    case 0n:
      rows = fixture(32n, 0, scramble((block + tick : U32)))
      Leaf{encode_leaf(compact, rows, tick, block)}
    case 1n+p:
      +next = (block * 2 : U32)
      a b = encode_tree(p, compact, tick, next) encode_tree(p, compact, tick, (next + 1 : U32))
      Branch{a, b}

def hash_bytes(xs: List<U32>, acc: U32) -> U32:
  match xs:
    case Nil{}:
      acc
    case h <> rest:
      hash_bytes(rest, ((acc .^. h) * 16777619 : U32))

def consume(packets: Packets) -> U32:
  match packets:
    case Leaf{bytes}:
      hash_bytes(bytes, 2166136261)
    case Branch{a, b}:
      x y = consume(a) consume(b)
      (x + y : U32)

def samples(count: Nat, +compact: Bool, +tick: U32) -> IO(Unit):
  match count:
    case 0n:
      IO.pure(Unit, Unit{})
    case 1n+rest:
      do IO<Unit>:
        begin : Nat <- IO.now()
        hash : U32 = consume(encode_tree!(12n, compact, tick, 1))
        end_time : Nat <- IO.now()
        IO.print(Nat.show(Nat.sub(end_time, begin)) ++ " " ++ U32.show(hash))
        samples(rest, compact, (tick + 1 : U32))

def run(args: List<String>) -> IO(Unit):
  match args:
    case _ <> "compact" <> Nil{}:
      samples(23n, True{}, 1)
    case _ <> "raw" <> Nil{}:
      samples(23n, False{}, 1)
    case _:
      IO.die(Unit, 1, "pass raw or compact")

def main() -> IO(Unit):
  IO.bind(List<String>, Unit, IO.args(), run)
