---
id: 9604
title: "A page that runs the HTTP server, the Workers and the Shopify Functions"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
language_feature: node-http
goal: platform
related: [9447, 9452, 9510, 9518]
---

# `/demos/edge/`

`examples/http-server` and `examples/edge-workloads` are only in the repository. The page runs them in the browser:
visitors choose a program, change a request or a cart, and see what the WebAssembly module answers.

## Implementation Plan

- `scripts/edge-demo/`: `programs.mjs` lists the programs and what to send them. `bundle.mts` joins each with what it
  imports to one script. That script is the JavaScript build, and js2 compiles the same text. The results are committed.
- The HTTP server is the file of `examples/http-server`, unchanged, on the lean `http` (#9510). `bundle.mts` resolves the
  names by which its files ask for each other. `buffer.js` has the part of `Buffer` that the server uses.
- `host.ts`: values, clock and timers around a module, from the runtime's own `value-bridge.ts` and `wake-host.ts`.
- `website/public/shared/measure.js`: timing and the worker around it, which the page on Python imports had for itself.

Acceptance criteria:

- [x] Every program answers every example as its JavaScript does: `tests/issue-9604-edge-demo.test.ts`.
- [x] Events of the server arrive one after the other, with the browser's timers.
- [x] The page on Python imports works as before.
- [x] Every figure comes from a run.

## Result

Node 24.24.0, median of 9 fresh processes, 2026-12-25, JavaScript / js2. One round answers the first
example of a program, text in and text out:

| Program | gzip, kB | Cold, ms | Warm, µs |
| --- | --- | --- | --- |
| HTTP server | 21.9 / 308 | 5.9 / 43.2 | 7.48 / 60.3 |
| JSON API | 1.8 / 114 | 1.05 / 12.2 | 7.98 / 37.7 |
| Signed session | 2.2 / 94 | 1.55 / 14.7 | 25.5 / 158 |
| Page of a shop | 1.1 / 81 | 1.02 / 13.7 | 65.7 / 709 |
| Redirects and A/B test | 1.4 / 130 | 2.12 / 11.8 | 1.69 / 9.37 |
| Volume discount | 0.8 / 50 | 0.723 / 6.48 | 7.85 / 51.2 |
| Cart validation | 0.7 / 58 | 0.638 / 7.28 | 5.19 / 26.3 |

## How the native server was measured

The page's table on the server comes from the trial of #9510 on 2026-12-25: `server.cjs` and the lean `http` joined to
one file for linear memory, translated to LLVM (`js2 --native`, #9438), with a small host in C (epoll). Server on one
core, `wrk` beside it, `GET /products`: 94,000 requests a second with 14 MB, Node 24.24 53,000 with 60 MB. First answer
from the start of the process: 1.5 ms and 23.1 ms. With one connection both take the same time, 37 and 38 µs. js2 cannot
build this form by itself yet: it takes the fixed fields over several files and the choice of the `http` module.
