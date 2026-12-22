# Throwaway prototype of #8374

Not for merging. It keeps the experiment reproducible; the results are in `plan/issues/8374-temporal-library-prebuilt-image.md`.

- `prototype-src.patch`: `git apply` on main 999d893268. It contains PR 8398, PR 8430 and `claude/ir-8337-spread-construct`
  at f02798f881 (merged, two conflicts resolved by hand), and the prototype's own hooks, each marked `PROTOTYPE #8374`.
- `scripts/`: belong in `.tmp/f2/` of that checkout (`build2.sh` in `.tmp/`), `programs/` in `.tmp/f2/`, `.tmp/f2/r/` and
  `.tmp/mini/`. `build2.sh <name>` bundles the compiler into `.tmp/bundles/<name>.mjs`.
- `dump.mjs` writes a module before the final passes, `link.mjs` links a consumer to an image, `lift.mjs` measures a
  program in place against lifted, `bench.mjs` measures hot loops.
