# Octane harness (#874)

Runs a DOM-free subset of [Octane v9](https://github.com/chromium/octane)
on node (V8, the 1× reference) and on js2 (lanes `ir`, `ir-linear` and `native`), with Octane's own
reference constants and validation checks, so a js2 Richards score is directly
comparable to published Octane numbers (e.g. NightMonkey, VMIL 2026: Richards
AOT ~16.4k vs native JIT ~28k; Porffor passes only richards at 1470).

```bash
pnpm run benchmark:octane:fetch        # pinned sources → .octane-cache/<commit>/, SHA256-verified
pnpm run benchmark:octane              # all benches × node, ir, ir-linear, native, porffor
pnpm run benchmark:octane -- --only richards,deltablue --lanes node,ir --timeout 300
pnpm run benchmark:octane -- --only richards --tamper   # self-test: must report wrong-result
```

Output: `benchmarks/results/octane-latest.json` + `octane-<timestamp>.json`
(both gitignored). `pnpm run refresh:benchmarks:octane` runs every lane but
`porffor` and writes `benchmarks/results/octane.json`, the file the website shows;
`benchmark-refresh.yml` does this on main (#9435), so do not commit it by hand.
The merge queue's speed guard (`benchmarks/speed-guard/`, #9322) builds on its driver.

## What is fetched, and why nothing is vendored

`fetch.mjs` downloads 11 files from `raw.githubusercontent.com/chromium/octane`
pinned to commit `570ad1ccfe86e3eecba0636c8f932ac08edec517` (Octane is
retired, so the pin is final) and verifies each against the SHA256 in
`manifest.json`; a mismatch deletes the file and exits non-zero. The sources are
mixed BSD-3 / MIT / zlib / **GPL-2** (deltablue), so they are only downloaded and
executed locally, never committed. `manifest.json` records the license per file.

Selected: richards, deltablue, crypto, raytrace, navier-stokes, splay, regexp,
earley-boyer, box2d, zlib, code-load, typescript, mandreel. Excluded with a reason
(printed as `skipped` rows): pdfjs, gbemu — see `manifest.json` `excluded`.

zlib and code-load give texts to `eval` at run time, which QuickJS runs (#11080).
`runTimeCodeGlobals` in `manifest.json` names the globals that those texts read.

## How a row is produced

`driver.mjs` builds ONE source per bench that every lane consumes:
declared-global shims (`var alert, print, performance`, plus `setupEngine` for
crypto and `Mandreel_timeouts` for mandreel) + `base.js` + the bench file,
verbatim + an epilogue exporting `octane_run(reps)` (lazy Setup once, then `reps` runs of every benchmark in the
suite) and `octane_teardown()`. No benchmark body is edited.
One thing is left out: a top-level function that a later one of the same name
replaces (mandreel has 12). The last one counts in a script, but the driver is
a module, where the second one is a SyntaxError.

`run.mjs` spawns **one child process per (bench, lane)** with two wall-clock
budgets: `--timeout` (compile + instantiate, default 900 s — mandreel
compiles for minutes) and `--run-timeout` (the
measured run after the worker reports it is ready, default 600 s). A killed
worker becomes a `skipped` row whose `reason` names the phase:

| lane | worker | how |
| --- | --- | --- |
| `node` | `worker-node.mjs` | driver as a plain script in a fresh node process; calibrates `reps` so one call ≥ 50 ms |
| `ir` | `worker-js2.mjs` | `target: "standalone"` through the Prepared whole-program front door (`src/test262/test262-prepared-entry.ts`, `wholeProgram: { kind: "prepared-program-required" }`) — the IR-only path test262's `TEST262_COMPILER_PATH=ir` measures. The driver is written as TypeScript with number signatures on its two exports, because only a typed export is host-callable on this path. The row records `irEmitted` (proof the binary is the Prepared emission) and `irAbortBodies` / `irAbortSample` (functions compiled to the run-time abort, with the refusal reason). |
| `ir-linear` | `worker-js2.mjs` | the same with `target: "linear"` |
| `native` | `worker-native.mjs` | the module of `ir-linear` as an executable, as `js2 --native` builds it, but without LLVM's optimizations above 20 MB; needs `ir-linear` in the same run and clang. The program times itself |
| `porffor` | `worker-porffor.mjs` | `$PORFFOR_DIR/porf` (default `/home/user/porffor`); `skipped` when absent |

The node row's `reps` is passed to every other lane (identical work). Each row
gets exactly one status: `skipped` (with `reason`, incl. timeout) ·
`compile-error` · `invalid-wasm` · `instantiate-error` · `runtime-error` ·
`wrong-result` (a throw matching the bench's Octane validation message) ·
`pass-unvalidated` (box2d: Octane has no check) · `pass`. Only the two pass
states carry timings, so a wrong answer cannot score. Failure rows carry the
error text (Wasm exceptions decoded through the module's `__exn_tag` /
`__exn_render_*` exports) and the driver / `.wasm` paths under `.tmp/octane/`
for reproduction.

## Reading the numbers

- **Score** = `reference[0] / meanUsPerRun × 100` — Octane's formula from the
  mean. **Ratio** = `node.minUsPerRun / lane.minUsPerRun` (minimum of the
  samples, as
  `benchmarks/cross-engine`). Deviations from Octane proper are listed in the
  JSON `methodology` field (fixed reps instead of a 1 s window, up to 5
  samples and none started after a minute, splay
  latency not measured, arithmetic mean over the two parts of crypto /
  earley-boyer).
- **Cold** (`coldUs`, the js2 lanes and their node reference): a fresh process per
  sample, from the program in memory to the end of its first run
  (`benchmarks/cold/`). `minUsPerRun` is the warm time.
- **Absolute numbers are instance-specific.** The JSON records `uptime` and
  `loadavg`; read the restart-trap paragraph in
  [`../cross-engine/README.md`](../cross-engine/README.md) before comparing two
  runs. Compare lanes within one run only.
- A geomean is printed only over benches that pass on every lane that passes
  anything.

## One-line changes through the ordinary CLI

After `pnpm build` and `pnpm run benchmark:octane:fetch`, run
`node benchmarks/octane/cli-pairs.mjs` to compare each control with a
single edit. Add `--beside-linear` to build both memory models in one
invocation. The command writes JSON to stdout and a summary to stderr.
Use the same Node release for the compiler and for running the programs.
Node 24.24.0 supports the required Wasm exception instructions by default.

The runner removes only the suite registration from each pinned script.
It calls DeltaBlue 2,000 times and runs NavierStokes for 100 frames,
including its checksum at frame 15. One script publishes a function as
`globalThis.program`. The other changes only the checksum call to
`checkResult.call({}, solver.getDens())`. Both variants retain the
original checks. The JavaScript reference runs as a classic script so
the unbound call keeps its original receiver.

The CLI receives `--target wasi -O` with mutable built-ins. Each build
records elapsed time including CLI startup, the proof counts in the
compiler report, and byte lengths and hashes. With `--beside-linear`,
the build time covers both outputs. The proof counts describe the IR.
Each pair runs six times per engine, reversing order on alternate rounds
and starting a new process for each sample. `runMs` measures the whole
script or WASI command after module compilation and initialization.
`wallMs` includes the Node process. `slowdown` is the median of the six
ratios of changed to control execution time. A failed check, missing
output or failed process stops the run. These figures are separate from
the website's calibrated Octane scores.

## Latest committed results

Run `2026-10-10T07:28Z`, `pnpm run benchmark:octane` (all defaults), compiler
at `837fdb3105` (no `src/` change in the harness commit; `js2Dirty` in the JSON
only reflects the uncommitted harness files). Machine: 4 vCPU Intel Xeon @
2.80 GHz, 16 GB, node v22.22.0, linux-x64; `uptime` 1:23 at the end of the
run, load average 2.36 / 3.38 / 4.89 — **other agents were working on the box,
so the node scores are noisy** (richards scored between 23.5k and 29.5k across five
runs in this session). Porffor is not installed on this container.

| bench | node (V8) score · mean / min µs per run · reps | js2 gc | js2 standalone | js2 linear | porffor |
| --- | --- | --- | --- | --- | --- |
| richards | **28208** · 125 / 100 · 409 | runtime-error | runtime-error | compile-error | skipped |
| deltablue | **53422** · 124 / 97 · 840 | runtime-error | runtime-error | compile-error | skipped |
| crypto | **15411** · 1727 / 1610 · 22 (×2 parts) | skipped (run timeout 180 s) | runtime-error | compile-error | skipped |
| raytrace | **50199** · 1474 / 1350 · 37 | runtime-error (init) | compile-error | compile-error | skipped |
| navier-stokes | **29594** · 5015 / 4772 · 15 | runtime-error | runtime-error | compile-error | skipped |
| splay | **3955** · 2060 / 1414 · 120 | runtime-error | runtime-error | compile-error | skipped |
| regexp | **6457** · 14108 / 13837 · 4 | runtime-error | runtime-error | compile-error | skipped |
| earley-boyer | **17404** · 3829 / 3379 · 10 (×2 parts) | invalid-wasm | invalid-wasm | compile-error | skipped |
| box2d | **54744** (unvalidated) · 9924 / 7405 · 2 | invalid-wasm | runtime-error (init) | compile-error | skipped |
| zlib, code-load, typescript, pdfjs, mandreel, gbemu | skipped (excluded, see manifest) | skipped | skipped | skipped | skipped |

Node geomean over all 9: **21129**. No js2 lane passes any bench yet, so there is
no js2 score or ratio. Every js2 row's error text, compile time and binary size
are in the JSON and summarised under "Findings" in
`plan/issues/874-benchmark-compare-all-js-to.md`.
