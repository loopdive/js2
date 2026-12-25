---
id: 8916
title: "Parsed JSON read through a declared type gives NaN, null or a trap"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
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

## Ordinary pipeline (2026-12-24)

Decisions of the project lead, 2026-12-24: where a declared type is wrong at run time the program behaves as its JavaScript
does, and the ordinary pipeline, which the npm package uses, gets this fix although it is otherwise frozen.

### Implementation Plan

- `src/checker/parsed-data-types.ts`: after the type errors of the program are reported, a type that describes plain data (an
  interface or type literal of the program without methods) and that a value of unknown type reaches becomes `any` wherever the
  program names it. That is the form for which every read was already right.
- A value reaches a type through a cast, an annotation, an argument, a return, a type argument (`load<Order>(text)`), or as
  the parameter of a callback that an untyped value calls. The types of its members are reached too.
- It reuses the edits of #8930 (`source-edits.ts`) and the program replacement of #8525 (`edited-program.ts`, split off).
- Only a program that calls `JSON.parse` is looked at.

Acceptance: the reads above and those of #8999 equal node on `standalone` and `wasi`, for one file, several files and files on
disk; the program's type errors stay; types that no parsed value reaches keep their fixed layout.

### Result

- `tests/issue-8916-ordinary-typed-json.test.ts`: six programs against node on both targets. Before, `JSON.stringify` of a
  typed value left out the members its type does not name, a change through the typed name did not show in the parsed object,
  `null` read as `0`, and a typed callback trapped.
- Cost: reads of such a type are property lookups: a loop over 20,000 parsed records takes about 0.23 µs for each record with
  three reads. On main `846f2521a` the same loop traps. With the copies into fixed layouts of PR 8839 it takes about 0.005 µs, but
  such a copy loses members, `null` and identity. A type that no parsed value reaches is as fast as before.
- Open: `JSON.parse(text) as number[]` with a `null` inside reads `0`, since no declared object type is involved. A program
  that also has the fixed-width types of #8930 is left as it was.
- Found on the way, not fixed: a destructured constructor parameter of untyped data is 0
  (`class A { side: number; constructor({ side }: any) { this.side = side; } }`), on main too.

## Prepared path (2026-12-24)

Decision by the project lead, 2026-12-24: where a declared TypeScript type is wrong at run time, the program behaves as its
JavaScript does. Nothing is checked or cast at the type.

The Prepared path does that already, because it compiles the JavaScript that a typed module denotes (`stripTypes`):
`tests/issue-8916-prepared-typed-json.test.ts` reads and writes JSON through interfaces, optional members, arrays and class
instances (the rows of #8999 among them) as Node does, on WasmGC and linear memory. The ordinary pipeline has
its own section above.
