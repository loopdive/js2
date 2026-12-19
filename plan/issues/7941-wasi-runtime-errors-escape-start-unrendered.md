---
id: 7941
title: "WASI: a TypeError raised by the runtime escapes `_start` as a bare Wasm exception; only user `throw` is printed"
status: ready
sprint: Backlog
created: 2026-12-09
updated: 2026-12-09
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: runtime
language_feature: error-handling
goal: correctness
parent: 7936
---

# #7941 — uncaught runtime errors are not reported on WASI

## Reproduction (main `a9df2da8`, 2026-12-09, `--target wasi`, `node:wasi`)

```ts
console.log("before"); throw new Error("boom");
// prints "before" and "Error: boom" — fine
```

```ts
const o: any = JSON.parse("null"); const x = o.x; console.log("after", x);
// prints nothing; the host sees `Exception [WebAssembly.Exception] {}`
// node: TypeError: Cannot read properties of null (reading 'x')
```

Inside a `try`, the same error is caught and `String(e)` gives
`TypeError: Cannot access property on null or undefined`, so the error object
exists. The top-level handler that renders a user `throw` does not cover
errors thrown by runtime helpers (they probably throw on a different tag or
outside the region the `_start` wrapper guards).

Under wasmtime this ends as an uncaught-exception trap without a message, so a
WASI user cannot see why the program stopped.

## Implementation Plan

1. Find where `_start` renders an uncaught user exception (the
   `__exn_render_*` exports exist, see `src/codegen/index.ts` #2962) and check
   which tag the runtime helpers throw on.
2. Make every JS-level exception reach the same top-level handler: print
   `Uncaught <name>: <message>` to fd 2 and call `proc_exit(1)`.
3. Root test: runtime TypeError, RangeError from a builtin, and user throw all
   print to stderr and exit with 1.

## Acceptance criteria

- The three cases above print a message on stderr and exit with status 1 under
  `node:wasi` and wasmtime.
