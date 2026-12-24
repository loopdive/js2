---
id: 8916
title: "Parsed JSON read through a declared type gives NaN, null or a trap"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: codegen
language_feature: json
goal: correctness
related: [3680, 8915]
origin: "Project lead, 2026-12-24: try compiled programs on Wasmtime and edge platforms and write down what works and what is missing (#8915)"
---

# #8916 — Parsed JSON read through a declared type gives NaN, null or a trap

## Problem

A value from `JSON.parse` is a dynamic object. As soon as the source gives it an
interface, the reads go through a struct of that shape, which the value is not:

```ts
interface L { id: string; qty: number }
const l = JSON.parse('{"id":"ab","qty":3}') as L;
l.qty;        // NaN            (Node: 3)
l.id.length;  // null dereference (Node: 2)

const c = JSON.parse('{"lines":[{"qty":3}]}');
c.lines.filter((l: L) => l.qty > 2);  // illegal cast (Node: one element)
```

Measured 2026-12-24 at `93444e9a1` with `compile()`, targets `standalone` and
`wasi`, same result on both. With `any` in place of the interface all of them
are right. The Prepared IR path (types stripped) gives the right answer for the
same reads on WasmGC and on linear memory.

This is how most TypeScript request handlers are written, so it is the first
thing a user on an edge platform hits. #3680 proposes a validating cast as a
feature; this issue is only about the wrong result.

## Implementation Plan

The old direct-AST path is frozen, so the fix is that these programs reach the
IR, where the declared type does not choose the representation.

1. Find where the ordinary pipeline refuses these functions for the IR, and
   whether typed sources take the Prepared path once it is the default.
2. Until then, a declared object type on a dynamic value must not become a
   struct cast: read through the dynamic property path.

Acceptance: the reads above equal Node on `standalone` and `wasi`; the comment
in `examples/cloudflare-worker/handler.ts` goes away and the handler uses an
interface; no second struct/dynamic read helper is added.

## Prepared path (2026-12-24)

Decision by the project lead, 2026-12-24: where a declared TypeScript type is wrong at run time, the program behaves as its
JavaScript does. Nothing is checked or cast at the type.

The Prepared path does that already, because it compiles the JavaScript that a typed module denotes (`stripTypes`):
`tests/issue-8916-prepared-typed-json.test.ts` reads and writes JSON through interfaces, optional members, arrays and class
instances (the rows of #8999 among them) as Node does, on WasmGC and linear memory. The ordinary pipeline is unchanged and still
wrong, so the issue stays open until typed sources take this path.
