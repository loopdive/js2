# Trial: one optimizer step in Rust (2026-12-27)

Dead code (`src/ir/passes/dead-code.ts`, branch `claude/number-ranges`, 82700fe48) in Rust, over a module held as columns
of 32-bit words in one memory. No standard library, no allocation, no calls out, a C interface of one function that
takes a range of functions. The same source builds natively and as Wasm; the Wasm imports nothing.

Machine: cloud container, 4 cores, Xeon 2.3 GHz, Node 24.24.0, Rust 1.100.1, clang 18.

**Same results.** The columns in front of and behind every `dropDeadCode` call of real builds were recorded: Acorn (872
calls, 287,230 instructions) and all 805 programs of `prepared-proving-programs.json` (4,358 calls, 89,960
instructions; 48 calls with unreachable blocks). Every changed column, the answer and the dropped allocations in order
are equal in all variants below.

## Time, all 872 calls of one Acorn build, milliseconds

| | first run in a new process | later runs, median |
| --- | --: | --: |
| TypeScript today | 40 (in the build itself: 40) | 33 |
| TypeScript, columns of the whole module, plain loops | 20 | 10.6 |
| Rust as Wasm | 11 | 7.5 |
| Rust as Wasm, no checks of the bounds | 9.8 | 6.9 |
| C as Wasm (no checks) | 8.8 | 7.5 to 8.2 |
| Rust native | 6.1 | 5.7 |
| Rust as Wasm, 2 / 4 threads | | 5.5 / 2.9 |
| Rust native, 2 / 4 threads | | 4.1 / 2.3 |

First runs of the first five rows but Rust native: median of 9 processes. A build runs each call once, so the first
column is what a build sees. The proving programs behave alike (rows 540 to 674, first run: 15 / 5.5 / 2.7 ms).

- **Crossing the boundary:** 872 calls instead of one cost 0.1 ms. What costs is copying: with today's arrays per
  function, copying in and out turns the 11 ms into 16. Loading the Wasm takes 0.6 ms.
- **SIMD:** no gain (7.8 against 7.5). The step follows links and looks up single words. A loop that only scans one
  column gains: 0.48 ms TypeScript, 0.10 Wasm, 0.05 Wasm with SIMD, 0.013 native. The words must lie in the order of the
  loop; a look into a second column by number has no SIMD instruction in Wasm.
- **Size of the Wasm, bytes** (built for size): Rust 6,536, without checks 4,332, C 2,661. After wasm-opt and gzip
  2,515 / 2,052 / 1,321.

## What it can bring

Profile of an Acorn build (24.8 s): folding 173 ms, value reuse 100, dead code 28, joining blocks 1. Reading functions
into columns takes 772 ms, making objects again 49. So all converted steps together are 0.3 s, 1.2 % of the build.
Porting them saves about 0.2 s at most (ESTIMATE, from the ratio of this one step; only this one was measured).

## Costs of a port

- Every step has to work without objects. Value reuse still asks some (`#recordAnswer`), folding computes with constants
  and texts that are objects.
- Build: Rust stable with `wasm32-unknown-unknown`; this core compiles in 0.3 s. Threads in Wasm need a core library
  built with atomics; here the one of `wasm32-wasip1-threads` was used without its libc.
- npm: the `.wasm` goes into `dist/`. JSR publishes only `.js` and `.d.ts` from `dist`, so there it needs another entry
  or a text inside of the JavaScript.
- js2 compiling itself: the result would have to contain this second module. Not tried.
- One implementation must remain, or both have to be kept equal.

## Run it

`node harness/bundle.mjs <repo>/.tmp/rs/h/capture.mjs` with `.tmp/rs/fixtures` linked to `tests/fixtures`, then
`node h/capture.mjs acorn acorn=<acorn.mjs>` or `node h/capture.mjs rows rows=0-805`. `OUT=<dir> sh build.sh`. Bundle
`harness/bench.ts` with esbuild into `<dir>` beside `worker.mjs`, then `node bench.mjs <prefix> <mode> <rounds>` (modes
at the top of the file) and `<dir>/bench <prefix> <rounds>`. Each run compares its result with the recording.
