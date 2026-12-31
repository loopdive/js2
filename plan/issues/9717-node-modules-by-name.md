---
id: 9717
title: "Load `https`, `tls`, `dns`, `child_process`, `worker_threads`, `vm`, `v8` and `dgram` in WASI commands"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9689, 9701]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #9717: the modules a package names in its first lines

## Problem

Many packages load `https`, `child_process` or `worker_threads` at their top and use them only in some of their
functions. js2 refused the whole program for the import.

## Implementation Plan

- The eight modules and `dns/promises` join `SHIPPED_MODULES`: Node's own files, cut to what a program takes. Those that
  stand on files or connections are there only in a program with a system.
- Bindings for what they ask of C++: `tls_wrap`, `js_stream`, `contextify`, `v8`, `heap_utils`, `internal_only_v8` and
  `serdes`. js2 has nothing behind them yet, so each member throws `js2 does not provide <name>` when it is called.
- `runtime/loader.js` sets the order of addresses of `dns`, as Node does before a program starts.

## Acceptance criteria

- Each module has the members it has in Node.
- What needs no C++ answers as in Node: checks of arguments, `tls.checkServerIdentity`, `dns.lookup` of an address,
  `https.Agent`, the values of the main thread in `worker_threads`.

## Left open

- Behind the names: TLS, processes, workers, contexts and scripts of `vm`, V8's format for values.
- `http2`, `module`, `cluster`, `domain`, `inspector` and `repl` are still refused at the import.
