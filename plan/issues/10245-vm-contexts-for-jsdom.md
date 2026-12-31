---
id: 10245
title: "Support vm context checks and foreign globals in jsdom's package graph"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: ir
goal: npm-library-support
related: [10064, 10149]
---

## Reproduction

On b2c03c1bcc, the unmodified jsdom 30.0.1 package entry is refused in
6.5 seconds at vm.isContext(this[window]) in lib/api.js. The Window module
also uses vm.createContext(vm.constants.DONT_CONTEXTIFY) and vm.runInContext.
The default constructor does not enable scripts. The separate dynamic
benchmark uses a CommonJS loader graph, with a different compilation path.

## Implementation Plan

- Extend the existing binding analysis in src/node-library/vm-module.ts
  to recognize context checks on member values, and the fresh global form
  of createContext. Share the same realm identity and reservation logic.
- Support reading the context global and its intrinsic names with
  runInContext. Stop on unsupported script text before any evaluation
  outside the realm. Leave unsupported syntax and rebound methods guarded.
- Add tests for identity and isolation, ordinary objects, evaluation order,
  independent contexts, unsupported calls and the existing runInNewContext.
  Inspect the exact package entry and benchmark separately, using the
  original queries and native checksums. Report validated modules and
  runtime results separately. Never change the package or bypass a query.
- Keep the collector separate from source generation, avoid duplicating
  resolver logic and preserve the existing standalone admission tests.

## Verification and scope

With the standalone realm reachability change on 8c4821a5, both the ordinary
ESM path and a Prepared CommonJS graph returned foreign globals in validated
modules with no host imports. Separate CommonJS files using vm and node:vm
observed the same context. Dynamic scripts outside the supported keys stopped
in the VM, with no evaluation in the importing environment.

In the actual jsdom 30.0.1 dynamic driver, three unlinked requires in api.js,
Window.js and HTMLScriptElement-impl.js now resolve to one private module.
The resolved file count is 1,202, up from 1,201. This is a loader and context
fix only. It does not supply filesystem or worker services, support arbitrary
scripts, or establish that a full JSDOM query runs. The package still reads
the default style sheet through fs.readFileSync and resolves a worker file
through require.resolve, independently of these calls.
