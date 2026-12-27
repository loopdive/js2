# Cold-Start Benchmark

This harness loads [the direct-path default](../../scripts/lib/direct-path.mjs).
Record the compiler path separately from the storage target when reporting
results. A standalone target alone does not establish a Prepared IR run.

Compares fresh-process cold-start times across three execution paths:

1. **Wasmtime** — precompiled `.wasm` in `wasmtime run`
2. **Wasm-in-Node** — same `.wasm` loaded and instantiated in a fresh Node.js process
3. **JS-in-Node** — equivalent JavaScript source in a fresh Node.js process

## Methodology

Each measurement spawns a **fresh process** (no warm caches). Timing covers:
- **Total wall time**: process start to exit (measured by the parent)
- **Load time**: module load / Wasm instantiation (measured inside the child)
- **Execute time**: first call to the exported entrypoint (measured inside the child)

Each program is run `N` times (default 10) and the median is reported.

## Historical command

**The runner cannot discover the inputs in this checkout.** It reads
`benchmarks/competitive/programs/` before timing anything. The files now
live in [the website corpus](../../website/public/benchmarks/competitive/programs/).
The [corpus manifest](../../scripts/lib/landing-benchmark-corpus.mjs) records
the paths, arguments and expected outputs. Until the runner uses the current
location, use the following command only on a revision with the old layout.

```bash
node benchmarks/cold-start/run-cold-start.mjs --runs 10
```

Results are written to `benchmarks/results/cold-start-<timestamp>.json`.
