---
id: 9452
title: "An example HTTP server on Node's own http, compiled, with connections from outside"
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
depends_on: [9405]
related: [9038, 9447, 9442, 8919]
origin: "Project lead, 2026-12-25: an example HTTP server with Node compatibility and workloads typical of Cloudflare or Shopify"
---

# #9452 — An example HTTP server on Node's own `http`, compiled, with connections from outside

## Problem

With #9405 a compiled program has Node's `http` and connections within itself.
Nothing outside reaches them, so there is no server yet that `curl` can ask, and
no figure for one. Two things are missing: a way in for bytes, and a clock. On a
clock that stands still, or jumps to the next timer, a listening server never
comes to rest, because Node's `http` looks after its connections every 30 seconds.

## Implementation Plan

All in `examples/http-server`; no change to the compiler or to Node's modules.

1. `server.cjs`: a server as one writes it for Node. It knows nothing of the rest.
2. `clock.js` runs before Node's modules and puts `Date.now`, `setTimeout` and
   `clearTimeout` into the hands of the host. The bindings already use just these.
3. `gateway.cjs` gives each outside connection a connection of the program to
   itself, so that `net` and `http` run unchanged.
4. `host.mts` moves bytes between TCP and the program. It knows no HTTP.
5. `bench.mts` compares the answers and the time with the same file in Node.

Code quality: one concern per file, no copy of a binding, and no patched module.
A WASI host can replace `host.mts` without a change to the others.

## Result

Figures: `examples/http-server/README.md`. The compiled server gives the same
answers as Node to the six requests of the benchmark, but for the date.

The test compiles `clock.js` and runs `gateway.cjs` in Node. It does not compile
the server, which takes 6 minutes and 9 GB of memory; `bench.mts` covers that.

## Left open

- `new Date()` without a value does not use a replaced `Date.now`, so the `Date`
  header says 1970. The bindings for WASI (#9038, step 5) are the place for it.
- The module holds all of Node's modules that `http` can reach.
- WasmGC only. Linear memory has not been tried with Node's modules.
