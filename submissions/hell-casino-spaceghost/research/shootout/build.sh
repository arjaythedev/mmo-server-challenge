#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
out=${SHOOTOUT_OUT:-build/shootout}
mkdir -p "$out"
out=$(realpath "$out")
cc_bin=${CC:-clang}
nelua_bin=${NELUA:-nelua}
bend_bin=${BEND:-bend}
case "$("$bend_bin" version)" in *2.0.40*) ;; *) echo "The hybrid host targets Bend 2.0.40" >&2; exit 1;; esac
compile() {
    "$cc_bin" -std=gnu11 -O3 -flto -ffp-contract=off -pthread -I. "$@"
}
compile -c linux.c -o "$out/linux.o"
"$bend_bin" research/shootout/hybrid/classifier.bend -o "$out/bend.c"
compile -c "$out/bend.c" -o "$out/bend.o"

# Override the numeric module only in the experimental build directory.
stage=$(mktemp -d "$out/hybrid-source.XXXXXX")
trap 'rm -rf "$stage"' EXIT
cp ./*.nelua research/shootout/aoi.nelua "$stage/"
mkdir -p "$stage/presence"
cp presence/staff.bin "$stage/presence/"
cp research/shootout/hybrid/visibility.nelua "$stage/visibility.nelua"
pair() {
    "$nelua_bin" --code --release -o "$out/$2.c" "$1"
    (cd "$stage" && "$nelua_bin" --code --release -o "$out/$3.c" "$(basename "$1")")
    compile "$out/$2.c" "$out/linux.o" -lcrypto -lm -o "$out/$2"
    compile -Dmain=relay_program -c "$out/$3.c" -o "$out/$3.o"
    compile "$out/bend.o" "$out/$3.o" "$out/linux.o" -lcrypto -lm -o "$out/$3"
}
pair server.nelua nelua hybrid
pair research/shootout/aoi.nelua aoi-nelua aoi-hybrid
"$bend_bin" research/shootout/aoi.bend -o "$out/aoi-bend.c"
compile "$out/aoi-bend.c" -lm -o "$out/aoi-bend"
