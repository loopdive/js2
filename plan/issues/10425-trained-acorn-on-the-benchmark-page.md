---
id: 10425
title: "Benchmarks: Acorn trained on sample runs, and a choice of memory and engine for WebAssembly"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: website, benchmarks
goal: performance
related: [10262, 9235, 10056]
---

# #10425: Acorn trained on sample runs, as its own figure

## Problem

#10262 can train the Acorn build for WasmGC on sample runs, but only a local script uses it. The project lead on
2026-12-28: the website shows the trained build as a separate, clearly labelled figure beside the normal one.

The same day he changed what the pages show: Native and WebAssembly side by side. WebAssembly is linear memory in V8
unless the visitor switches to WasmGC or to Wasmtime. The serverless section always runs in Wasmtime.

## Implementation Plan

- `scripts/lib/acorn-benchmark.mjs`: one more lane, "WasmGC, Node.js, trained on sample runs". It belongs to WasmGC, so
  the page shows it there. The normal lanes stay as they are.
- `scripts/generate-acorn-benchmark.mjs`: that lane's module comes from `tests/dogfood/acorn-profiled-benchmark.mjs`, in
  a process of its own. The training texts are esbuild and Axios, never the measured text. If the training fails, the
  lane says so and the others are published.
- `scripts/benchmark-lifecycle.mjs`: Pages validates the newest measurement, which can be older than a new lane. It
  accepts the lanes that the file holds, otherwise every deploy would fail until the next measurement. The generator
  still demands all of them.
- `website/components/benchmark-speed-data.js`: `CHOICES` holds both switches, their values and defaults. It replaces the
  filter by target with its "All". Old addresses with `?target=all` or `?target=native` show the default.
- A lane of the serverless section has `anyEngine`, so the engine switch leaves it alone. Where only the chosen
  WebAssembly is not measured, a line says so.

## Acceptance

- The trained figure stands beside the normal one, measured in the same run and in the same way.
- A file without the new lane still validates.
- Quality: no second training path and no second way to measure.

## Results

A full run of the generator on 2026-12-28, on a cloud machine with 4 cores (x64, Node.js 22.24), based on main 778f990fa:

| Acorn for WasmGC, Node.js | First parse | Later parses | Module |
| --- | ---: | ---: | ---: |
| normal | 129 ms | 33 ms | 1.18 MB |
| trained | 130 ms | 27 ms | 1.33 MB |

Six alternating runs of both modules gave medians of 30.3 and 26.4 ms, so 13 % less time. #10262 measured 20 % on ARM. The
training takes about 3.5 minutes. CI measures the published figure.
