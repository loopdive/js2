---
id: 7993
title: "Build an oversized string literal as one flat string, once"
status: done
created: 2026-12-15
updated: 2026-12-15
completed: 2026-12-15
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7986, 7989, 7994]
assignee: "ttraenkler/claude-perf"
reasoning_effort: high
---

# Build an oversized string literal as one flat string, once

A string literal longer than 10,000 characters is stored as 10,000-character
pieces and joined into a chain of concatenation nodes every time the literal
is evaluated. Whoever reads a character from it then pays for the chain on
every read. The Acorn benchmark passes its 230,975-character input this way,
so the cost sits inside the measured interval and V8's side does not have it.
This issue builds such a literal as one flat string, the first time it is
needed, and keeps it.

## Problem

`selectNativeStringLiteral`
(`src/runtime/wasmgc/values/string-literal-bodies.ts:60`) answers `callable`
for a literal longer than `ARRAY_NEW_FIXED_MAX` (10,000, the limit of one
`array.new_fixed` instruction, line 29). `splitOversizedNativeLiteral`
(line 163) cuts it into pieces, each a global, and
`buildOversizedNativeStringLiteral` (line 171) emits a function that joins the
pieces with one `ConsString` (a concatenation node with a left and a right
half, also called a rope) per piece, on every call.

Reading a character needs a flat string. `__str_flatten`
(`src/runtime/wasmgc/values/string-flatten-bodies.ts`, `flattenEntryBody`
line 433) passes a flat string through after one type test. For a node it
calls `__new_flat_string_if_needed` (`flattenConsBody`, line 6), which copies
the whole tree into a new array the first time and rewrites the node to
"flat left half, empty right half". The holder still holds the node, so every
later read fails the type test and makes the two calls again.

The benchmark driver evaluates the literal inside the measured function
(`tests/dogfood/acorn-prepared-standalone-corpus.mjs:45-47`:
`var text = <literal>` in `parseSelf`).

## Measurement

Call census of one warm self-parse, raw module, main `c15b745da0`, 2026-12-15
(`census-helpers/census.sh`; counts are exact and equal across repeats):

| Per warm parse | Entries |
| --- | ---: |
| `__strlit_materialize_1` (the literal is rebuilt) | 1 |
| `__str_copy_tree` (230,975 code units copied) | 3 |
| `__new_flat_string_if_needed`, all from `__str_flatten` | 147,219 |
| of those, from the character-read helper | 34,560 of its 39,124 calls |

So one parse allocates and copies a 462 KB array and makes 147,219 pairs of
calls that a flat input would not make. The time share is not measured yet;
it is an estimate of under 2 % of the parse, and slice 1 measures it.

## Implementation Plan

### What changes

The function that materializes an oversized literal builds a flat string on
its first call and returns that same string afterwards:

1. one module global per oversized literal, a nullable reference to the flat
   string, initially null;
2. on the first call: allocate one array of the full length, copy each
   piece's code units into it, make a flat string over it, store it in the
   global;
3. on every call: return the global's value.

A string is an immutable value and its identity is not observable, so
returning the same string twice changes no behaviour.

### Where it lives

| File | Change |
| --- | --- |
| `src/runtime/wasmgc/values/string-literal-bodies.ts` | `buildOversizedNativeStringLiteral` (line 171) takes the cache global and emits "return it when set, else build flat and set it" with `array.new_default`, `array.copy` and `struct.new` of the flat string type. The rope-building body is deleted, not kept beside it. |
| `src/backend/wasmgc/resources/native-string-literals.ts` | the recipe (`visit`, lines 131-156) declares the mutable cache global next to each `literal-materializer`; `fillNativeStringLiteralResources` (line 436) passes it. |
| `src/codegen/native-string-literals.ts` | `ensureOversizedNativeStringLiteralHelper` (line 70) passes its own cache global, so both callers keep one body. |
| `tests/issue-7993-flat-oversized-string-literal.test.ts` | new |

No new instruction is needed: `array.new_default` and `array.copy` are in the
`Instr` union (`src/wasm/model/instructions.ts:202,208`).

### Soundness

| Hazard | Pinned by |
| --- | --- |
| a literal of exactly 10,000, 10,001 and 20,001 units (piece boundaries) | test compares every code unit with Node |
| a surrogate pair split across two pieces | test with an astral character at the boundary |
| the literal evaluated twice, compared with itself and with a concatenation of equal text | test (`===`, `length`, `charCodeAt`, `slice`, use as a property key) |
| two different oversized literals in one module | test (two cache globals) |
| JS-environment output | the equivalence gate; if that lane reaches the changed body, its bytes change and the change is limited to the standalone resources caller, with the reason stated in the PR |

### Slices

1. The cached flat build, the test, and the measurement: the three counters
   above go to 0, 0 and under 100 per warm parse; allocated bytes per parse
   (Session B's `tests/dogfood/acorn-prepared-heap.mjs`) fall by about the
   size of the input; paired timing with `tests/dogfood/acorn-prepared-paired.mjs`.
2. Only if slice 1's memory figure justifies it: build the array from a
   passive data segment with `array.new_data`, which needs that instruction
   and a data count section in the emitter and removes the pieces. Not planned
   until measured.

### Acceptance criteria

1. Acorn's 23 exact ASTs and 2 public APIs match; no abort body.
2. The new test passes on Node 25.9.0; test262 ES5 on the IR path is
   unchanged; JS-environment output is byte-identical or the PR states why
   the changed bytes are confined to oversized literals and the owner agrees.
3. Per warm self-parse: `__new_flat_string_if_needed` under 100 entries,
   `__str_copy_tree` 0, `__strlit_materialize_1` returns the cached string.
4. Code quality: one body builder for both callers, no second literal form,
   the file stays within the size budgets without a grant.

## Open questions

- Does the JS-environment lane emit this body for a long literal? The
  equivalence gate answers it in slice 1.
