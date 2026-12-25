---
id: 9235
title: "Acorn, cold and warm, is the first benchmark on the website"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: feature
area: website
goal: developer-experience
---

# #9235 — Acorn cold and warm as the first benchmark

## Problem

The homepage showed only small kernels (loops, hashing). It had no real program from npm, and no figure for the time
until a freshly loaded program has done its first piece of work. Project lead, 2026-12-25: Acorn becomes the first
example, with cold and warm figures.

## Implementation Plan

- `scripts/lib/acorn-benchmark.mjs`: the program, the lanes, the rows and their validation.
- `scripts/generate-acorn-benchmark.mjs`: compiles the pinned Acorn once per backend through
  `compilePreparedBenchmark` (the compile step of every CI benchmark), with wasm-opt level 3, and runs each lane.
  Every cold sample is a fresh process, from opening the parser's file to the first finished parse.
- `scripts/acorn-bench-child.mjs` (Node.js) and `benchmarks/wasmtime-cold-host/src/bin/acorn.rs` (Wasmtime, machine
  code made ahead of time) print the same fields. The text to parse is handed over after the module was loaded.
- `benchmark-refresh.yml` measures it with the other benchmarks; `benchmark-lifecycle.mjs` validates and publishes it.
- `website/index.html`: the first group of the benchmarks section, reusing `<perf-benchmark-chart>`.
- Acceptance: no figure is typed into the page; a lane that fails shows "failed" and does not stop the refresh; each
  lane must find as many statements as JavaScript does.

## Result

`benchmarks/results/acorn-benchmark.json`, measured 2026-12-25 on a shared 4-core container (Node.js 22, Wasmtime 46),
medians in milliseconds. CI replaces the file with its own run.

| Lane | cold, one line | cold, Acorn's own source | warm |
| --- | --- | --- | --- |
| JavaScript, Node.js | 8.2 | 59 | 7.2 |
| Linear memory, Wasmtime | 1.1 | 44 | 40 |
| Linear memory, Node.js | 23 | 104 | 37 |
| WasmGC, Node.js | 37 | 222 | 37 |
| WasmGC, Wasmtime | 14 | 177 | 120 |

## Where the time goes

- **Node.js, cold.** The compiled file holds WebAssembly, not machine code. V8 translates each function when it is
  first called, and the module is 1.7 to 2.1 MB for 230 kB of JavaScript, which V8 starts from bytecode. A second parse
  of one line in the same process takes 0.3 ms. With the machine code made beforehand (Wasmtime) the wait is gone.
- **Warm.** Once V8 has optimized the JavaScript, it is about five times as fast as either backend.

## Also here

The report page's checkbox "Standalone-only (not in JS host)" is removed: the JS host is retired, and the project lead
asked on 2026-12-25 for no JS host toggle on the website. #9212 was already in the merge queue.

The refresh workflow measures Acorn too since the pull request that brought its two lines. They came apart from the rest, because the merge
queue's app may not enqueue a change of a workflow.
