---
id: 10778
title: "A package for Node can load http, https, net and tls without a system"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: feature
area: node
goal: npm-library-support
related: [9576, 10244, 10253, 10434, 9717]
---

# Network modules for packages

## Problem

ws 8.23.4 is unverified on the npm page: its driver stops at the start, because the package requires `https`. The driver
only asks `WebSocketServer.shouldHandle`, which opens no connection. js2 has `http`, `https`, `http2`, `net`, `tls` and
`dgram`, but only for a program with a system (a WASI command). webpack and undici require them too.

## Implementation Plan

- `shippedModule` in `src/node-library/shipped-modules.ts`: a standalone program for Node (`platform: "node"`) could load
  one system module, `child_process`. Now it can load all of them except the files, which `privateFs` admits, and `cluster`,
  `domain` and `node:test`, which rest on the process of a command. Nothing else is needed: without a system the binding
  `tcp_wrap.js` connects the sockets of the program with each other.
- `ws` in `tests/dogfood/popular/operations.mjs` gets `privateNodeSpec`, as `glob` and `postcss` have it.
- The npm page gives ws 30 instead of 15 minutes per driver (`scripts/lib/npm-compat-limits.mjs`).
- `tests/issue-9576-node-net-http-wasi.test.ts` states which module loads for which program.

A program for a page (no `platform`) still cannot load them.

## Acceptance criteria

- ws gives Node's answers with the driver of the npm page.
- The list of modules stays the only one.

## Result

Measured on 2026-12-31 on four cores:

- ws alone, all passes: compiled in 419 s, 19.0 MB; `/ws`, `/ws?a=3` and `/other` give 1, 1, 0 as in Node.
- The dynamic driver of the npm page: measured, 2.08 µs per call against 0.17 µs in Node. The report took 12 min 46 s,
  other work beside it at first. The linear lane stops with a compile error, as for the other packages with Node's modules.
- A standalone program with a `net` server and a client of its own (`prefer: "quick-build"`, 78 s, 9.2 MB) exchanges
  `ping` and `pong` and closes both.

The library of Node's modules that ships compiled (`nodeImageText`) takes its list from `shippedModule`, so it holds these
modules too, as the one for commands does already.
