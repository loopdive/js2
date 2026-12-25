---
id: 9447
title: "Typical edge programs on Cloudflare Workers and Shopify Functions, measured against JavaScript"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: docs
language_feature: n/a
goal: platform
related: [641, 8915, 8919, 9405]
origin: "Project lead, 2026-12-25: an example HTTP server with Node compatibility and workloads typical of Cloudflare or Shopify"
---

# #9447 — Typical edge programs on Cloudflare Workers and Shopify Functions, measured against JavaScript

## Problem

`examples/cloudflare-worker` (#8915) shows that a handler runs, not how it
compares with JavaScript. For Shopify Functions nothing had been tried (#641),
and its text claimed advantages over Javy that nobody had measured. The HTTP
server on Node's own `http` follows separately; it needs #9405.

## Implementation Plan

1. `examples/edge-workloads`: four Workers and two Shopify Functions as plain
   JavaScript modules that know nothing of the compiler, one file each.
2. `build.mts` compiles each to WasmGC and linear memory on the IR path. One
   `worker.js` serves the source and both compiled forms, so that only the
   program differs. One `adapter.wat` links any function to Shopify's API.
3. `bench.mts` measures size, cold and warm in `workerd`, and size, memory and
   instructions in Shopify's `function-runner` next to Javy, and compares each
   answer with Node's.
4. The test compiles the examples' own files and checks the answers and the
   shape of a linked function.

No compiler change. Code quality: no workload has platform code, and no platform
file has code for one workload.

## Result

Figures and how they were measured: `examples/edge-workloads/README.md`.
All six programs answer as in Node in both outputs. Workers: 10 to 45 times as
long as JavaScript when warm. Shopify: about 1.6 times Javy's instructions with
WasmGC, within the limits for size and memory. The claims in #641 do not hold.

## Left open

- Setting a property by a name known only at run time costs about 3,900
  instructions. It is a third of the instructions of both Shopify Functions.
- The linear memory output grows by 256 pages at once, which alone exceeds
  Shopify's 10 MiB.
- Linear memory is not freed between calls into the same instance.
- `compiled.js` takes `splitValueBridge` from `src/` because the published
  helper brings the compiler with it (#8919).
