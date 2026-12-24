---
id: 9076
title: "IR: a size written `1 << 11`, or a constant named `window`, makes a typed array a general object"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8951, 8993, 9049]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it"
---

# #9076 — Two proofs that gave up too early

## Problem

Two of the 17 glorp programs that keep typed arrays as general objects (2026-12-24, all compiled) do so for a reason
that has nothing to do with the arrays:

```js
const HASH_SIZE = 1 << 11; const head = new Int32Array(HASH_SIZE);  // lz77-hashchain-match: a length nobody knew
const window = new Int32Array(128); window[i] = 0;                  // rolling-median-deglitch: "writes the global object"
```

## Implementation Plan

| Step | Where |
|---|---|
| A left shift by a known count that loses no bit has a range: it is a product | `shiftRangesLeft` in `src/ir/analysis/integer-range.ts`, asked by `static-numeric-range.ts` |
| After `const window = …`, `let` or `class` at the top level, that name is no longer the global object in the file. A `var` of a script still is, and so is a name declared further in, or by `declare` | `prototypeUse` in `src/shared/intrinsic-prototype-writes.ts` |

Reused: `multiplyRanges`, `int32Range`, `scriptGlobalLexicalNames`, `isAmbientDeclaration`.

**Acceptance:** every program answers what the JS engine does; both programs keep their arrays as memory of numbers.

## Result

Time of the two programs, WasmGC, same machine, 2026-12-24, on top of #8993 and #9049 (they also store under keys read
from an array): lz77-hashchain-match 3.24 ms before, 0.31 ms after; rolling-median-deglitch 148 ms before, 33 ms after.
All 198 glorp programs give the expected result.

## Checks

- 805 programs of the byte-identity corpus: no difference from main.
- 20 related test files: 1,256 tests pass, 6 fail; the same 6 fail on main under Node 22.

## Review

One review by an agent with fresh context: verdict YES on correctness (about 320 programs compared with Node and main) and
on quality. Fixed: an imprecise comment and a name. Not changed: `scriptGlobalLexicalNames` keeps its name, and two
callers filter ambient declarations out of it, because the old code generator asks for them too.
