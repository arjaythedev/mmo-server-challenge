import Base
import ./hybrid/classifier.bend as Classifier

def component(v: U32) -> F32:
  (U32.to_f32(((v >> 8n) .&. 2047 : U32)) * 0.25 - 256.0 : F32)

def classify_pairs(n: Nat, seed: U32, hash: U32) -> U32:
  match n:
    case 0n:
      hash
    case 1n+rest:
      +x = (seed * 1664525 + 1013904223 : U32)
      +y = (x * 1664525 + 1013904223 : U32)
      band = Classifier.classify(component(x), component(y))
      classify_pairs(rest, y, ((hash .^. band) * 16777619 : U32))

def samples(n: Nat, +seed: U32) -> IO(Unit):
  match n:
    case 0n:
      IO.pure(Unit, Unit{})
    case 1n+rest:
      do IO<Unit>:
        start : Nat <- IO.now()
        hash : U32 = classify_pairs(4194304n, seed, 2166136261)
        stop : Nat <- IO.now()
        IO.print(Nat.show(Nat.sub(stop, start)) ++ " " ++ U32.show(hash))
        samples(rest, (seed + 1 : U32))

def main() -> IO(Unit):
  samples(23n, 1)
