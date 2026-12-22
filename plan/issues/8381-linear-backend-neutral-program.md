---
id: 8381
title: "The linear backend lowers a neutral program: strings on both backends"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: refactor
area: ir, runtime, backend
language_feature: compiler-internals
goal: ir-full-coverage
parent: 8379
depends_on: [8380]
---

# #8381 — The linear backend lowers a neutral program: strings on both backends

Second step of #8379: the first program with objects that runs on both backends from one runtime. A source function that
compares string literals with `===` and reads `.length` compiles for WasmGC and for linear memory.

## Implementation Plan

### Target structure

New directory `src/backend/linear/`, one concern per file:

| File | Concern |
|---|---|
| `quickjs-layout.ts` (in `src/shared/contracts/`) | tags and offsets of quickjs-ng v0.16.1 |
| `value-code.ts` | boxing and unboxing of `JSValue` |
| `record-layout.ts` | declared type → layout |
| `bump-allocator.ts` | `__alloc`: one pointer that moves up, eight-byte aligned, grows the memory, never frees (ADR-0017) |
| `heap.ts` | construct, fill and copy records and sequences on top of `__alloc` |
| `static-image.ts` | string literals as data |
| lowering | neutral operation → address arithmetic, function by function, after the ledger is sealed |

- For linear the ledger keeps neutral bodies and refuses a GC instruction with the name of the function that holds it.
- The string policy of the linear target allows native strings; the gates that ask `backend === "wasmgc"` for strings ask
  for the capability instead.
- `{x: n}`, `[n]` and `"abc".charCodeAt(n)` compile today to a 48-byte module that traps. They run or are refused.

### Reused and removed

- Reused: the prototype's encoding, layouts, static data and type tests, keyed by declared types.
- Removed: the reader of finished GC modules (`lower-module.ts`) and carrier detection by GC struct name.

### Acceptance

- One test runs the same source on both backends and compares the results.
- WasmGC output stays byte-identical.
- No runtime module exists twice, and no runtime body asks which backend it is for.
- Code quality: the lowering has one arm per neutral operation; no file above 300 lines.
