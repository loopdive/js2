# Acorn standalone IR handoff

Start with **lin287**. The last [paired run](RESULTS.md) reached about 0.78× native V8. The parser runs on one thread with private linear memory and zero imports. SIMD ran in string helpers and the delimiter scanner, including 4,876 vector loads in the scanner. No parallel Acorn parser was implemented.

This is an experimental snapshot. The patches reconstruct an isolated compiler and its tests, including local adaptations of #8476, #8508, #8461, #8463, #8464, #8683 and #8686. Some files predate the current main branch. Applying the snapshot to the live compiler would also undo unrelated work. Keep it isolated. The profiler and backend223 patches reconstruct two training tools. They are separate from the compiler that produces the benchmark module.

## Restore

Use a fresh checkout of this PR, Node 25.9.0 and the repository dependencies installed with pnpm. Run from the repository root in Bash. The pinned base is required even if main advances. Only the scratch directory receives compiler changes.

```bash
set -eu
d=plan/handoffs/acorn-linear
h=.tmp/handoff
base=f0aaa674405b4a46361160c72338cdab5e02ac70
test ! -e "$h"
mkdir -p "$h/backend287"
git ls-tree -r --name-only "$base" > "$h/base-files"
cut -c67- "$d/source-287.sha256" | grep -v '^src/' | grep -Fxf "$h/base-files" > "$h/extras"
git archive "$base" src $(cat "$h/extras") | tar -x -C "$h/backend287"
git apply --no-index --whitespace=nowarn --directory="$h/backend287" "$d/linear-287.patch"
git apply --no-index --whitespace=nowarn --directory="$h" "$d/harness.patch"
ln -s ../../../node_modules "$h/reader279/node_modules"
for p in profiler287 backend223; do
  mkdir "$h/$p"
  cp -R "$h/backend287/src" "$h/$p/"
  cp "$h/backend287/package.json" "$h/$p/"
  git apply --no-index --whitespace=nowarn --directory="$h/$p" "$d/$p.patch"
done
for n in 287 293 294; do
  if test "$n" != 287; then
    cp -R "$h/backend287" "$h/backend$n"
    git apply --no-index --whitespace=nowarn --directory="$h/backend$n" "$d/variant-$n.patch"
  fi
  (cd "$h/backend$n" && shasum -a 256 -c "../../../$d/source-$n.sha256" > "../check$n.txt")
done
```

## Run when resources permit

The full build is expensive. It saves neutral plans for normal and mutation drivers, trains on esbuild and Axios, then applies the profiles, O4 and branch hints. Use the pinned test dependencies. If a training hash differs, investigate the input before continuing. The scripts use the repository Acorn setup. Generated binaries and package caches are excluded.

```bash
h=.tmp/handoff
bash "$h/build287.sh"
ACORN_WARMUPS=48 ACORN_BLOCKS=48 node "$h/pair.mjs" "$h/comparison.json" forward \
  linear="$h/group8452d-lin287/hinted.wasm" v8=tests/dogfood/.acorn/package/dist/acorn.mjs
```

The example is one two-lane comparison. The historical direct and GC binaries from the original multi-lane comparison are external to this handoff. Inspect the replay reports and mutation results before comparing speed. For an alternative, use a fresh restore and apply exactly one variant to the scratch backend287 after checking the base. Keep the driver paths unchanged and retrain. Variant 291 is a SIMD field-key experiment. Variant 293 propagates return proofs to arguments. Variant 294 includes 293 and private typed calls. The latter two have complete source manifests. The reconstructed sources were hash-checked. The full timing run was made before packaging.
