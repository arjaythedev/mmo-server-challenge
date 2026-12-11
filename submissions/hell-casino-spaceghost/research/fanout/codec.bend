import Base

# Simulation positions are f32. The roster fixes a half-open 256-unit tile.
type Position is Data:
  Position{x: F32, y: F32, flags: U32}

# A tile-local coordinate uses 13 bits at 1/32-world-unit resolution.
type Row is Data:
  Row{x: U32, y: U32, flags: U32}

def prepare(source: +List<Position>, +origin_x: F32, +origin_y: F32) -> +List<Row>:
  match source:
    case Nil{}:
      Nil{}
    case Position{x, y, flags} <> rest:
      qx = F32.to_u32(((x - origin_x) * 32.0 : F32))
      qy = F32.to_u32(((y - origin_y) * 32.0 : F32))
      Row{qx, qy, flags} <> prepare(rest, origin_x, origin_y)

type Column is Data:
  Coarse{}
  Fine{}
  Flags{}

type Writer is Type:
  Writer{word: U32, bits: Nat, bytes: List<U32>}

# Each column is a little-endian bit stream. At most 7 bits carry between rows.
def drain(n: Nat, +word: U32, bytes: List<U32>) -> Writer:
  match n:
    case 8n+rest:
      drain(rest, (word >> 8n : U32), (word .&. 255 : U32) <> bytes)
    case rest:
      Writer{word, rest, bytes}

def write(w: Writer, value: U32, width: Nat) -> Writer:
  match w:
    case Writer{word, +bits, bytes}:
      drain(Nat.add(bits, width), (word .|. (value << bits) : U32), bytes)

def finish(w: Writer) -> List<U32>:
  match w:
    case Writer{_, 0n, bytes}:
      List.reverse(&1, U32, bytes)
    case Writer{word, _, bytes}:
      List.reverse(&1, U32, word <> bytes)

def append(kind: Column, row: Row, w: Writer) -> Writer:
  match kind row:
    case Coarse{} Row{x, y, _}:
      value = ((x >> 3n) .|. ((y >> 3n) << 10n) : U32)
      write(w, value, 20n)
    case Fine{} Row{x, y, _}:
      value = ((x .&. 7) .|. ((y .&. 7) << 3n) : U32)
      write(w, value, 6n)
    case Flags{} Row{_, _, flags}:
      write(w, flags, 8n)

def maybe_append(include: Bool, kind: Column, row: Row, w: Writer) -> Writer:
  match include:
    case True{}:
      append(kind, row, w)
    case False{}:
      w

def column(rows: +List<Row>, +kind: Column, +mask: U32, w: Writer) -> List<U32>:
  match rows:
    case Nil{}:
      finish(w)
    case row <> rest:
      enabled = U32.is_ne((mask .&. 1 : U32), 0)
      column(rest, kind, (mask >> 1n : U32), maybe_append(enabled, kind, row, w))

def prepend_u32(+v: U32, tail: List<U32>) -> List<U32>:
  (v .&. 255 : U32) <> ((v >> 8n) .&. 255 : U32) <> ((v >> 16n) .&. 255 : U32) <> (v >> 24n : U32) <> tail

# Trusted encoder. The caller supplies the installed roster's 32 slots in order.
# Near and flagged are subsets of present. All three columns share slot order.
def encode(+rows: +List<Row>, tick: U32, block: U32, epoch: U32,
           +present: U32, +near: U32, +flagged: U32) -> List<U32>:
  xy = column(rows, Coarse{}, present, Writer{0, 0n, []})
  fine = column(rows, Fine{}, near, Writer{0, 0n, []})
  flags = column(rows, Flags{}, flagged, Writer{0, 0n, []})
  payload = List.append(&1, U32, xy, List.append(&1, U32, fine, flags))
  masks = prepend_u32(present, prepend_u32(near, prepend_u32(flagged, payload)))
  prepend_u32(tick, prepend_u32(block, prepend_u32(epoch, masks)))
