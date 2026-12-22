---
id: 8493
title: "Search and compare character sequences in steps of 16 bytes on linear memory"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
complexity: M
feasibility: high
reasoning_effort: high
task_type: performance
area: backend
language_feature: strings
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8456]
related: [8494, 8495, 8427]
origin: "Project lead, 2026-12-22: SIMD on the linear backend, first the bulk operations on sequences"
# 2026-12-22: two new instructions (`i64.ctz`, `i8x16.narrow_i16x8_s`), one case each in the switch over all opcodes.
loc-budget-allow:
  - src/emit/binary.ts
func-budget-allow:
  - src/emit/binary.ts::encodeInstr
---

# #8493 — Search and compare character sequences in steps of 16 bytes

## Problem

The runtime searches and compares strings one character at a time on both backends. WasmGC cannot do better: it has no
instruction that loads 16 bytes from a GC array. Linear memory can.

**Where the time goes** on linear memory at 41b2215fb9 (V8's sampling profiler, 0.2 ms, after 1.5 s of warm-up, Node
25.9.0, 2026-12-22), self time of the functions whose loop runs over characters:

| Program | search | compare | white space, words | change of case |
|---|---|---|---|---|
| `string/includes` | 45 % | | | |
| `string/indexOf` | 36 % | | | |
| `mixed/text-search` | 30 % | 14 % | | |
| `string/replace` | 18 % | | | |
| `string/split` | 17 % | | | |
| `mixed/csv-parse` | 15 % | | | |
| `string/startsWith-endsWith` | | 35 % | | |
| `string/trim` | | | 48 % | |
| `string/case-convert` | | | | 38 % |
| Acorn, one parse | 1 % (regular expressions) | 1 % | 7 % | |

So search and compare come first: they are the largest share in most programs, and general JavaScript uses them most.
White space and words are #8494. Loops over number arrays are #8495; they need the arrays of #8369 on main.

Copying already uses `memory.copy`. Filling is not in any profile above 0.5 %, so it stays as it is.

## Facts about the memory

- **Elements are contiguous.** A sequence is one block; element `n` lies `n * size` bytes behind the first
  (`record-layout.ts`). Characters have 16 bits.
- **Alignment.** The first element is aligned to 8 bytes. A slice may start at any character, so an address is aligned to
  2 bytes only. `v128.load` takes any address; its alignment hint says 2.
- **Reading past the end is not allowed.** A sequence may end with the last byte of memory. With 8 characters or more, the
  last step reads the last 16 bytes of the range again, which overlaps the step before. From 2 to 7 characters the first
  and the last half are read, which may overlap, too.
- **`v128` stays inside one function** of the linear backend. It is in no field, parameter, result or neutral body.

## Implementation Plan

### One neutral operation

`sequence.scan` in `src/wasm/model/neutral-instructions.ts`, with two forms:

| `scan` | Operands | Result |
|---|---|---|
| `equal` | `a, aStart, b, bStart, count` | whether the `count` elements are the same |
| `search` | `a, aStart, b, bStart, length, from, last` | the first place between `from` and `last` where `length` elements of `b` stand, or -1 |

- The operation carries its own definition: `body`, neutral code that takes the operands from the stack and leaves the
  result. It is closed: no branch leaves it, and it does not return.
- **WasmGC** puts the body in the place of the operation (`neutral-to-gc.ts`). So it stays one character at a time, in
  the same function, without a call. A last operand that comes from the variable the body keeps it in stays there.
- **Linear memory** ignores the body and calls a helper that takes 16 bytes per step.
- Program passes see an ordinary nested body and need no case of their own, but for `rewriteChildren`.
- An element outside its sequence traps, at the latest where the scan reaches it.
- Characters of 16 bits only. Two NaN or two zeros would need a rule for numbers, and no user needs one yet.

### Modules

| Module | Change |
|---|---|
| `src/runtime/wasmgc/values/sequence-scans.ts` (new) | builds the two operations with their definitions |
| `string-equality-body.ts`, `string-affix-body.ts` | their loops become `equal` |
| `string-index-of-body.ts` | its two nested loops become `search` |
| `src/backend/linear/sequence-scans.ts` (new) | the helpers, added at first use |
| `src/backend/linear/module-sink.ts` | `helper(name, …)` writes a helper once. `heap.ts` kept a registry of its own before |
| `src/backend/linear/object-lowering.ts` | one case: operands, call, result |
| `src/optimize.ts` | wasm-opt leaves `__same_bytes` out of line, see below |

Removed: three loops that compare or search character ranges, each written by hand.

`src/codegen-linear/simd.ts` was a template only: it knows strings of bytes at another address, and it reads the rest one
byte at a time.

### `search`

It compares the first and the last character of the needle at 8 places at once and looks closer only where both agree.
Comparing the first alone would stop at every common letter.

### Acceptance

- Acorn on linear: 23/23 files and 2/2 API cases.
- Random strings on both backends against JavaScript, 0 different: lengths 0 to 33 and longer ones, every start from 0 to
  8, a difference in each place, needles that almost match, one-byte and two-byte characters, lone surrogates, slices and
  concatenations. Also a sequence that ends with the last byte of memory.
- Measured before and after in turns: `benchmarks/suites` and Acorn on linear memory, no benchmark slower; Acorn and the
  string benchmarks on WasmGC, not slower, and the module not larger.
- Code quality: one definition per operation; no backend condition in the runtime; no pass learns the operation.

## Changes to the first plan

- `equal` instead of a scan that returns how many elements agree. Its only other user would have been the order of two
  strings (`string-compare-body.ts`), which no benchmark spends time in, and WasmGC would have grown by 61 bytes. So that
  loop stays as it is.
- **wasm-opt.** In a program that only compares strings, `-O3` put the helper into string equality: 417 bytes became 597.
  V8 inlines no function above 500 bytes, and most comparisons end before the first character is read. `string/trim` took
  5 % longer. With `__same_bytes` out of line, equality has 386 bytes.

## Result

2026-12-22, Node 25.9.0, Apple silicon, machine under load. Before is b5a93c32f6.

**Correct.** Acorn: 23/23 files and 2/2 API cases on both backends. `tests/issue-8493-sequence-scans.test.ts`: 15 of 15.

**Size.** WasmGC gets smaller: Acorn 2,979,579 → 2,979,573 bytes, each of the 24 benchmarks by 3 to 15 bytes. Linear:
Acorn 4,196,119 → 4,196,351 bytes.

**Benchmarks on linear memory**, time after / before. Thread CPU time, medians of 41 blocks in turns; the mean of two runs
with the modules in opposite order:

| Program | as compiled | after wasm-opt -O3 |
|---|---|---|
| `mixed/text-search` | 0.80 | 0.79 |
| `string/startsWith-endsWith` | 0.80 | 0.85 |
| `string/includes` | 0.93 | 0.98 |
| `string/replace` | 0.96 | 0.92 |
| `string/indexOf` | 0.96 | 1.01 |
| `string/split` | 0.97 | 0.95 |
| the other nine of `string/` and `mixed/` | 0.97 to 1.02 | 0.94 to 1.02 |

A module against a copy of itself gave 0.93 to 1.06 in single runs, so a difference of a few percent says nothing. The
array benchmarks gave 0.96 to 1.00 in one run each. Acorn: no difference, 42.6 and 42.6 ms (means of two medians); it
spends 2 % of its time in these functions.

**WasmGC**, the same way: 0.92 to 1.02 for all 24 benchmarks but `array/reduce`, which gave 0.76 in both orders. It
compares strings only as property names. V8 probably inlines differently now; that is not verified. Acorn: 41.4 and
41.7 ms.

**Per scan** on linear memory, nanoseconds:

| Characters | 1 | 2 | 3 | 4 | 8 | 16 | 32 | 64 |
|---|---|---|---|---|---|---|---|---|
| `equal`, one by one | 1.5 | 2.1 | 3.1 | 3.8 | 7.1 | 14.0 | 27.6 | 54.6 |
| `equal`, in steps | 2.7 | 3.1 | 2.9 | 2.8 | 2.9 | 3.6 | 5.0 | 8.9 |
| `search` without a hit, one by one | 4.7 | 5.3 | 6.1 | 6.6 | 10.2 | 16.8 | 29.7 | 67.3 |
| `search` without a hit, in steps | 4.8 | 5.3 | 5.7 | 6.3 | 8.4 | 10.4 | 13.4 | 18.8 |

**What is slower:** `equal` over one or two characters, by about 1 ns, and a search in a long text that hits within the
first characters, by about 2 ns. No benchmark shows it.

**Not from this change:** `issue-3518-native-string-equality` (5 tests) and `issue-3518-bench-string-prepared-cutover`
(2 tests) fail on main at b8631823f1 as well.
