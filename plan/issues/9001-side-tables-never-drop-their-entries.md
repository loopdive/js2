---
id: 9001
title: "Generators, match results and arrays with a named property are never freed, and some get slower with every one"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: runtime
language_feature: generators, regexp, arrays
goal: performance
related: [6971, 3673, 4637, 3537]
origin: "Small programs compared with Node, 2026-12-24"
---

# #9001 — Generators, match results and arrays with a named property are never freed, and some get slower with every one

## Problem

On the ordinary path three kinds of short-lived object are kept in module-wide tables that nothing removes entries from. A
program that runs for long keeps growing. Two of the tables are also searched from end to end, so each new object costs more
than the one before.

```js
function* one(a) { yield a; }
let s = 0;
for (let i = 0; i < 40000; i++) for (const v of one(i)) s += v;
console.log(String(s));
```

| Generator calls | V8, `standalone` | Wasmtime, `wasi` | Prepared path, V8 |
| --- | --- | --- | --- |
| 10,000 | 0.6 s | 3.0 s | 0.13 s |
| 20,000 | 3.1 s | 11.9 s | 0.14 s |
| 40,000 | 18.6 s | over 50 s | 0.15 s |

Memory still in use after a forced garbage collection (`gc()` in Node 22), after 1, 2, 3 and 4 calls of the same function:

| Body, `run(20000)` | Ordinary path | Prepared path |
| --- | --- | --- |
| `const m = /b/.exec("abc"); acc += m.index;` | 13.7, 23.3, 32.5, 42.3 MB | 4.2 MB each time |
| `const o = [i, 1]; o.index = 2; s += o.index;` | 10.4, 16.6, 22.9, 29.1 MB, and 3, 17, 32, 40 s per call | 4.2 MB each time |
| `const o = { a: i }; s += o.a;`, for comparison | 4.1 MB each time | 4.1 MB each time |

A text-processing loop with `exec`, `replace` and `split` reaches 1.0 GB on Wasmtime after 2,000 rounds, and 18 MB on the
Prepared path. Measured on main `5d460360d`, 2026-12-24 in a cloud container with 4 cores; times include start-up.

## Cause

Read from the code. A heap profile should confirm each one.

- **Generators:** `__proto_from_function` (`src/codegen/proto-function-value.ts`) records a pair for every generator object in
  an append-only list and searches it first.
- **Match results:** `src/codegen/regexp-standalone.ts` (the "pre-append" step before the result's own properties are defined)
  adds each result to the overlay table of `src/codegen/vec-overlay.ts`.
- **Arrays with a named property:** `src/codegen/vec-props.ts` keeps one bag per array in a list keyed by identity.

#6971 describes the same design for constructor instances and solved it with a slot in the object.

## Implementation Plan

1. **Generators:** keep the view in a field of the generator state. Then the list holds functions only, whose number is limited
   by the program.
2. **Match results:** `index`, `input` and `groups` are fields of the result type (`native-regex.ts`), so reads need no table
   entry. Create one only when the program changes a result's property descriptors.
3. **Arrays:** a slot for the bag in the array type, as `$bag` for constructor instances. Measure what the extra field costs an
   ordinary array first; if it is too much, only arrays that a named write can reach get it.
4. One pull request per kind.

## Linear memory

`exec` in a long loop also grows on the linear backend of the Prepared path (1.3 GB for the same 2,000 rounds), because memory
is freed only per call or per loop pass that proves it can. That belongs to the memory regions of #8531 and is not part of this
issue.

## Acceptance criteria

1. 40,000 generator calls take at most four times as long as 10,000.
2. Memory after `gc()` stays level over four calls for all three bodies.
3. No loss in `Object.getPrototypeOf`, `instanceof` or property descriptor tests for these objects.
4. Quality: the replaced table code is deleted, not kept as a fallback.
