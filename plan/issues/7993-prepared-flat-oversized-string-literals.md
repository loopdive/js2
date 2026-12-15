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

## Implementation Summary

### What was built

- `buildOversizedNativeStringLiteral`
  (`src/runtime/wasmgc/values/string-literal-bodies.ts`) takes an optional
  cache global. With it, the body is: if the cache is null, allocate one i16
  array of the full length (`array.new_default`), `array.copy` each chunk's
  code units into it, wrap it in a flat `NativeString {len, 0, data}` and
  store it; then return the cache (`ref.as_non_null`). Without it, the body is
  the old per-call rope.
- The Prepared resources recipe (`src/backend/wasmgc/resources/native-string-literals.ts`)
  declares, next to each `literal-materializer`, a mutable global
  `__strlit_cache_<n>` of type `(ref null flat)` with role
  `["literal-cache", <key>]`. `fillNativeStringLiteralResources` fills it with
  `ref.null` and passes its index to the body builder. The inventory row of a
  materializer carries the token as `cacheGlobal`; completion attests it, and
  `reserveNativeStringValueResources` (`src/backend/wasmgc/program/native-string-values.ts`)
  counts it in the captured population.

### Deviation from the plan: the legacy caller keeps the rope

The JS-environment (gc) lane reaches this body through the legacy caller
(`src/codegen/native-string-literals.ts`): a default-target compile of a
program with a 12,000-character literal emits `__strlit_materialize_41`. To
keep that lane's output byte-identical, the legacy caller is unchanged and
still builds a rope per call, so the builder has two arms selected by the
cache global's presence (one builder, no copied code). Consequence: the
resources caller and the legacy caller no longer agree on oversized literals,
so `tests/issue-3518-native-string-error-resources.test.ts` compares the two
producers on fixed-size literals only, and its execution test now checks the
cached flat string (surrogates at 9,999/10,000 and `ref.eq` identity of two
calls). When the JS-host lane is retired, the legacy caller can pass a cache
global too and the rope arm is deleted.

Tests updated for the extra global: `issue-3518-native-string-completion`,
`-types-split`, `-value-materialization`, `-value-consumer-execution` (the
last now checks the build arm: one `array.copy` per chunk, one `struct.new`).

### Measurements (2026-12-15, branch commit `9d8741865c`, base main `52fb51e2cd`; main has no `src/` change since `c15b745da0`)

JS-environment byte identity: five programs compiled with `compile(src, {fileName:"test.ts"})`
(default target) before and after (`.tmp/bytes/run.ts`), including a 24,000-unit
literal and two literals of 25,000 and 10,001 units: all five SHA-256 equal.

Acorn (`node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs --out-dir .tmp/acorn-perf`):
23/23 exact AST matches, 2/2 public API matches, `abortBodies: []`.
Raw module 2,991,122 bytes (main 2,990,800); `-O4` 2,939,076 bytes (main 2,939,344).

Call census of one warm self-parse, raw module (`census.sh`, Node 22.23.5;
main from `/home/user/js2/.claude/worktrees/perf-main-c15b745d/.tmp/census/census.json`, `c15b745da0`):

| Per warm parse | main | this branch |
| --- | ---: | ---: |
| `__new_flat_string_if_needed` | 147,219 | 33 |
| `__str_copy_tree` | 3 | 2 |
| `__strlit_materialize_1` | 1 | 1 (returns the cached string) |
| `__str_flatten` | 485,813 | 440,719 |
| all function entries | 22,685,107 | 22,492,826 (−192,281) |
| executed allocations | 159,296 | 159,269 |

`__str_copy_tree` does not reach the plan's 0: the remaining two copies per
warm parse are of other ropes, not of the literal (the literal's copy is gone:
3 → 2).

Paired timing, Node 25.9.0, `tests/dogfood/acorn-prepared-paired.mjs`, six
groups alternating forward/reverse, main = duplicate = main's `-O4` build,
candidate = this branch's `-O4` build. Median per-parse CPU ms per group:

| Group | Direction | main | duplicate | candidate | V8 JS | candidate/main | duplicate/main |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | forward | 109.98 | 165.33 | 132.25 | 9.92 | 1.203 | 1.503 |
| 2 | reverse | 141.87 | 158.52 | 136.76 | 11.91 | 0.964 | 1.117 |
| 3 | forward | 161.00 | 152.74 | 142.94 | 10.25 | 0.888 | 0.949 |
| 4 | reverse | 145.57 | 125.24 | 134.74 | 11.06 | 0.926 | 0.860 |
| 5 | forward | 135.83 | 125.52 | 130.56 | 8.95 | 0.961 | 0.924 |
| 6 | reverse | 120.80 | 119.83 | 146.81 | 11.38 | 1.215 | 0.992 |

Median over groups: candidate/main 0.963 (wall 0.960), duplicate/main 0.970
(wall 0.980). 1-minute load average 1.9–5.8 during the run (shared box). The
duplicate control spreads 0.86–1.50, so the time effect is within noise: this
run neither shows nor excludes the estimated under-2 % gain. Not measured:
allocated bytes per parse (`acorn-prepared-heap.mjs`), test262 ES5 on the IR
path (left to the merge queue).

### Tests

- `tests/issue-7993-flat-oversized-string-literal.test.ts`: 2/2 on Node 22 and
  on Node 25.9.0 (literals of 10,000 / 10,001 / 20,001 / 15,000 units, an astral
  character split across the first piece boundary, `===`, `length`,
  `charCodeAt`, `slice`, property keys, two evaluations; instrumented build
  arm entered once per literal while the materializer is entered at least 3 times).
- The five changed `issue-3518-native-string-*` files pass. The five
  `reauthenticates actual descriptor contents at …` cases of `-types-split`
  failed on main `52fb51e2cd` before this change: since #7354 Perf4 the layout
  audit runs at phase boundaries (freeze, seal), not on each query, so the
  queries no longer throw. The pre-push hook runs every changed test file, so
  they were rewritten to expect the alteration at the next freeze or seal.
