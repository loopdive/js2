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
every read. The Acorn benchmark passes its input (230,947 UTF-16 code units; the
file is 230,975 UTF-8 bytes) this way,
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
(the lead's `census-helpers/census.sh`, which is not in the repository: it
lives in the lead's scratch folder, and #7986 plans a different, entries-only
tool; counts are exact and equal across repeats):

| Per warm parse | Entries |
| --- | ---: |
| `__strlit_materialize_1` (the literal is rebuilt) | 1 |
| `__str_copy_tree`: the literal once, plus two small ropes (231,124 code units copied in all, 177 of them the two ropes) | 3 |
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

- `buildOversizedNativeStringFlat(layout, chunks, globals, flatGlobal)`
  (`src/runtime/wasmgc/values/string-literal-bodies.ts`): if the flat global
  is null, allocate one i16 array of the full length (`array.new_default`),
  `array.copy` each chunk into it, wrap it as the literal and store it; then
  return the global (`ref.as_non_null`). The wrap is shared with
  `buildNativeWtf16LiteralInitializer` (`wrapNativeWtf16Literal`): the hashed
  subtype with the compile-time hash of the whole text whenever the layout has
  one (always on the Prepared path), so a keyed read does not re-hash the
  literal.
- `buildOversizedNativeStringRope(layout, chunks, globals)`: the old per-call
  rope, now called only by the legacy caller. Both builders share one chunk
  check; each caller calls its own.
- The Prepared resources recipe (`src/backend/wasmgc/resources/native-string-literals.ts`)
  declares, next to each `literal-materializer`, a mutable global
  `__strlit_flat_<n>` of type `(ref null flat)`, role `["literal-flat", <key>]`,
  key `<owner>:__strlit_flat:<materializer key>`. The key is built once in the
  recipe row (`flatKey`, carried like `chunkKeys`); its prefix keeps it apart
  from every literal key (`u8:`, `u16:`, `__strlit_materialize:`). The fill
  sets the global to `ref.null`; the inventory row carries it as `flatGlobal`;
  completion attests it; `reserveNativeStringValueResources`
  (`src/backend/wasmgc/program/native-string-values.ts`) counts it.

### Deviation from the plan: the legacy caller keeps the rope

The JS-environment (gc) lane reaches this body through the legacy caller
(`src/codegen/native-string-literals.ts`): a default-target compile of a
program with a 12,000-character literal emits `__strlit_materialize_41`. To
keep that lane's output byte-identical, the legacy caller still builds a rope
per call, so there are two named builders instead of one. The standalone
ordinary (non-Prepared) pipeline also still builds the rope through the legacy
caller; no follow-up is filed because that pipeline is frozen and the rope
builder is deleted with the legacy caller.

`tests/issue-3518-native-string-error-resources.test.ts` compares the two
producers byte for byte on fixed-size literals, and in a second case with two
oversized literals compares types, globals without the flat globals, and
function names and types.

### Review fixes (PR #8065)

The first version keyed the flat global as `<materializer key>:cache`: a
literal V next to `V + ":cache"` (both over 10,000 units, also when the second
is folded from `V + ":cache"`) threw "duplicate resource declaration key". It
also built a plain flat string, so every keyed read re-hashed the whole
literal. Both are fixed; the tests pin them.

### Measurements (2026-12-15, head `7ba1333a2c` = main `7ee47bbbb1` + this branch; base = main `7ee47bbbb1`)

JS-environment byte identity: five programs compiled with
`compile(src, {fileName:"test.ts"})` (default target) on base and head
(`.tmp/bytes/run.ts`), including a 24,000-unit literal and two literals of
25,000 and 10,001 units: all five SHA-256 equal.

Acorn (`node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs --out-dir .tmp/acorn-perf`,
Node 22.23.5): 23/23 exact AST matches, 2/2 public API matches,
`abortBodies: []`, on head and on base. Raw module 3,025,222 bytes (base 3,024,872).

Call census of one warm self-parse, raw module, Node 22.23.5
(the lead's `census-helpers/census.sh`, not in the repository, see above;
output `.tmp/census/census.json` of this worktree and of a base worktree, both
2026-12-15, on the measuring box only). The executed-allocation row needs that
script: #7986's planned tool counts entries only.

| Per warm parse | base `7ee47bbbb1` | head `7ba1333a2c` |
| --- | ---: | ---: |
| `__new_flat_string_if_needed` | 147,219 | 33 |
| `__str_copy_tree` | 3 | 2 (plan target 0) |
| `__strlit_materialize_1` | 1 | 1 (returns the cached string) |
| `__str_flatten` | 485,813 | 440,719 |
| all function entries | 18,809,401 | 18,617,120 (−192,281) |
| executed allocations | 159,296 | 159,269 |

No other function changes its count. `__str_copy_tree` does not reach the
plan's 0 because the plan misattributed the three base copies: they are the
literal once plus two small ropes (summed copy lengths 231,124 on base against
177 on the branch, from the census site counts, review of PR #8065); the
literal's copy is the one that is gone.

Allocated bytes per parse (`node --expose-gc tests/dogfood/acorn-prepared-heap.mjs <report.json>`,
Node 25.9.0, two runs each; output `.tmp/heap.out` of this worktree, on the
measuring box only):

| | base | head |
| --- | ---: | ---: |
| allocated bytes per parse | 11,241,034 / 11,237,315; 11,237,185 / 11,237,616 | 10,736,633 / 10,777,630; 10,772,844 / 10,736,873 |
| retained bytes per AST | 6,745,959 / 6,745,961 | 6,284,041 / 6,284,039 |

Between 460 KB and 505 KB less allocated per parse, and 461,920 bytes less retained per AST: the size of the literal's i16 copy
(230,947 × 2 bytes); the flat literal itself is now held once.

Keyed reads (`var k = <literal>; o[k] = 1;` then 20,000 reads of `o[k]`,
strict Prepared compile, median of 5 instantiations, Node 22, load 7–9;
probe `.tmp/review-quality/keyprobe.mts`; output
`/tmp/claude-0/-home-user-js2/9e608108-19c7-5a06-a100-b57eede02747/tasks/bpopw0847.output`,
19:25–19:27 UTC, on the measuring box only). The fix column ran on the
working tree before its commit: HEAD was `882bc29f83` with the fix
uncommitted, and that `src/` was committed unchanged as `7ba1333a2c` at 19:34
(the third delta review found no write under `src/` in between).

| literal | base `7ee47bbbb1` | first version `882bc29f83` | fix `7ba1333a2c` |
| --- | ---: | ---: | ---: |
| 9,999 units | 1.2 ms | 1.4 ms | 0.9 ms |
| 10,001 units | 2.8 ms | 1,003.6 ms | 1.6 ms |
| 30,001 units | 1.7 ms | 2,755.1 ms | 1.4 ms |

The same probe at commit `13dd4d8924` (third delta review, Node 22.23.5,
22:40 UTC, load 5.6; `.tmp/delta-review/round3/keyprobe-13dd4d8924.out` of
this worktree): 0.9 / 0.8 / 0.8 ms.

Paired timing (measured on the first version, `9d8741865c`, not re-run):
Node 25.9.0, `tests/dogfood/acorn-prepared-paired.mjs`, six groups
alternating forward/reverse, main = duplicate = main's `-O4` build. Median
per-parse CPU ms per group:

| Group | Direction | main | duplicate | candidate | V8 JS | candidate/main | duplicate/main |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | forward | 109.98 | 165.33 | 132.25 | 9.92 | 1.203 | 1.503 |
| 2 | reverse | 141.87 | 158.52 | 136.76 | 11.91 | 0.964 | 1.117 |
| 3 | forward | 161.00 | 152.74 | 142.94 | 10.25 | 0.888 | 0.949 |
| 4 | reverse | 145.57 | 125.24 | 134.74 | 11.06 | 0.926 | 0.860 |
| 5 | forward | 135.83 | 125.52 | 130.56 | 8.95 | 0.961 | 0.924 |
| 6 | reverse | 120.80 | 119.83 | 146.81 | 11.38 | 1.215 | 0.992 |

Median over groups: candidate/main 0.963, duplicate/main 0.970; load
1.9–5.8. The duplicate control spreads 0.86–1.50, so the time effect is within
noise. Not measured: test262 ES5 on the IR path (left to the merge queue).

### Re-measured at head `2548b1d986` (main `9f759c8dd0` + this branch; base = main `9f759c8dd0`)

The delta review of PR #8065 (2026-12-15) re-ran the evidence after the merge
of main that brought #8006. Its outputs are in `.tmp/review2-evidence/` of
this worktree, on the measuring box only.

- Census, Node 22 on both sides: all function entries 18,713,225 → 18,520,944
  (−192,281), executed direct calls −192,281, executed allocations
  159,296 → 159,269. Exactly three functions change: `__new_flat_string_if_needed`
  147,219 → 33, `__str_flatten` 485,813 → 440,719, `__str_copy_tree` 3 → 2.
  Module initialisation and the first parse change only in those three. The
  deltas equal the ones measured against `7ee47bbbb1`.
- Heap, Node 25.9.0, base / head / base / head: allocated bytes per parse
  11,233,855 / 11,241,160 and 11,237,379 / 11,202,159 on base, 10,737,710 /
  10,737,424 and 10,772,441 / 10,740,583 on head; retained bytes per AST
  6,745,961 / 6,745,959 → 6,284,041 / 6,284,039 (−461,920 = 2 × 230,947 + 26).
- Acorn: 23/23 exact ASTs, 2/2 public APIs, `abortBodies: []`, raw module
  3,025,791 bytes (base 3,025,441, +350). The walls runner
  (`tests/dogfood/acorn-prepared-walls.mjs --self-parse`): script form 865
  checks, 0 abort bodies, run completed (3,127,965 bytes); module form 865
  checks, 0 abort bodies (4,186,875 bytes).
- Bytes: the JavaScript environment (default target, 16 of the programs also
  as `test.ts`) and the ordinary standalone pipeline are identical on 32
  programs (80 compiles, 0 differ); the ordinary pipeline on the wasi, node and
  linear targets is identical on 37 files (111 compiles, 28 of them linear
  refusals on both sides, 0 differ). This replaces the five-program check of
  the first round. On the
  Prepared path only programs that reach an oversized literal change (+72 to
  +217 bytes). `scripts/prepared-byte-identity.mts` over its 805 programs:
  804 identical; the one that differs is the only program with a literal over
  10,000 units.

### Tests (head `7ba1333a2c`, one file per run, Node 22.23.5 and Node 25.9.0, same counts on both)

- `tests/issue-7993-flat-oversized-string-literal.test.ts` 6/6: literals of
  10,000 / 10,001 / 20,001 / 15,000 units, a split surrogate pair, `===`,
  `length`, `charCodeAt`, `slice`, property keys, two evaluations against
  Node; the materializer body shape and the hashed `struct.new` with the
  literal's hash; the build arm entered once per literal; the `V` /
  `V + ":cache"` pair at resource level and as three whole programs (written
  in order, reversed, folded from a concatenation). The four pair cases fail
  on the first version `882bc29f83` with "duplicate declaration key".
- `issue-3518-native-string-error-resources` 13/13, `-types-split` 20/20,
  `-completion` 10/10, `-value-materialization` 15/15,
  `-value-consumer-execution` 68/68.
- At head `2548b1d986`, Node 25.9.0: the same six files, same counts; on base
  `9f759c8dd0` `-types-split` is 15/20 (the five stale cases below).
- The five `-types-split` cases "reports descriptor contents altered before …"
  replace cases that were red on main since `c6f01d5ec1`: the layout audit
  runs at freeze and seal (#7354 Perf4), so they expect "altered type
  descriptor" and the failed state at the next phase boundary.

### Tests at head `7dcdad307c` (Node 22.23.5 and Node 25.9.0)

Written in reply to the delta review at `2548b1d986`: two cases assert the
rule behind the `V` / `V + ":cache"` pair (flat-global keys and literal keys
live in disjoint prefix spaces, with and without UTF-8 storage), so
`tests/issue-7993-flat-oversized-string-literal.test.ts` is 8/8 on both
versions (the pre-push hook on Node 22; the second delta review on Node 25.9.0).
With the flat key spelled `<literal key>:flat`, the whole file gives 2 failed,
6 passed: exactly the two new cases fail and the four pair cases pass, so the
pair cases alone do not catch that spelling (second delta review,
`.tmp/delta-review/mutation/mutant-flat.out` of this worktree). The flat builder
is renamed `buildOversizedNativeStringFlat`, to pair with
`buildOversizedNativeStringRope`; 39 compiles of 5 programs in 8 modes give
the same bytes before and after the rename (`.tmp/delta-review/bytes/compare.out`).
