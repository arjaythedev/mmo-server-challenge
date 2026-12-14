import Base

# The same exact f32 predicate as Meteor Relay. The three inclusive tests
# encode near, enter and retain in one result.
def classify(+dx: F32, +dy: F32) -> U32:
  +r2 = (dx * dx + dy * dy : F32)
  near = Bool.to_u32(F32.is_le(r2, 2500.0))
  enter = Bool.to_u32(F32.is_le(r2, 22500.0))
  keep = Bool.to_u32(F32.is_le(r2, 24025.0))
  (near + enter + keep : U32)

def host(f: F32 -> F32 -> U32) -> IO(Unit):
  import "./host.c"
  import "./host.js"

def main() -> IO(Unit):
  host(x => y => classify(x, y))
