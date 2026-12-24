---
id: 8647
title: "Linear memory: carry concrete record types in private values"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: objects
es_edition: multi
goal: ir-full-coverage
parent: 8379
related: [8381, 8427, 8456, 8613]
depends_on: [8513]
origin: "Project lead request to carry the full Acorn optimizations to linear memory"
---

# Carry concrete record types in private values

## Problem

The linear backend checks the high word of a boxed reference and then loads its type from
the allocation header. One subtype interval alone accounts for 1,393,320 executions of
that load and comparison in the December 22 Acorn control. Most allocations already have
a known concrete type when first boxed.

## Implementation Plan

- Use the existing canonical preorder numbers in `src/backend/linear/declared-types.ts`.
  Allow private tags only when the module owns its memory, the public interface carries
  only numeric values, and the complete hierarchy fits. Keep the existing layout for
  programs with an external reference boundary.
- In `src/backend/linear/value-code.ts` and `src/backend/linear/object-lowering.ts`, box
  a final type with a constant tag. When a reference has been widened, recover its
  concrete number from the header. Make the static image follow the same rule.
- Replace the tag plus header test in `src/backend/linear/type-tests.ts` with a tag
  interval. Reuse the existing number checks and write barrier. Keep NaNs, strings,
  small integers, null, booleans and undefined distinct from private addresses.
- Keep one type numbering and one interval check. No profile, function name or object
  shape in the compiler may identify the benchmark.

### Target structure (this issue, 8674 and 8678)

- `src/backend/linear/value-code.ts` owns the encoding: `PUBLIC_ENCODING` and `PRIVATE_ENCODING`
  are two values of one `ValueEncoding` (null, record tags, small integers). A helper that depends
  on the encoding takes it as an argument. None takes a flag, and no call site chooses.
- `src/backend/linear/declared-types.ts` picks the encoding once and answers `tags(type)`. The type
  number in a block header is the tag, so boxing a widened reference copies it.
- Whether a type is a plain number is asked in one place, `isScalar` in
  `src/wasm/physical/numeric-signatures.ts`, by both backends.
- A constant keeps the type of the instruction that made it (`src/backend/linear/static-image.ts`),
  so nothing reads a type back from the memory image.

## Acceptance Criteria

- No branch on the encoding outside `value-code.ts` and the choice in `declared-types.ts`. The two
  shortcuts for a zero null in `heap.ts` and `function-lowering.ts` ask `encoding.nil`.
- A widened reference preserves identity, its concrete subtype and its null behavior.
  Writes into older objects keep the target alive across exported calls.
- Numbers built from arbitrary bits stay numbers. Modules that expose a reference keep
  the existing tag encoding. Verify both the optimized path and the fallback.
- Compare complete warm Acorn parses with duplicate controls, WasmGC, V8 and the
  historical direct path. Check output independently of speed and report module size
  separately.

## Results

The linear backend now places a concrete type number in the high word of a private
reference. An interval check handles subtypes directly. A widened address reads the
concrete number once when boxed. The static image, write barrier and numeric encoding
use the same reserved range. An external reference boundary keeps the public encoding.

On 2026-12-22, Acorn 8.16.0 parsed its unchanged source as an ES2025 module on
Node 25.9.0, ARM64. Eight processes each used 48 warmups and 24 balanced blocks
of two full parses per variant. On the parent of this change (eab8e6d9cd9a, O4),
the two identical linear controls took 22.4931 and 22.4875 ms. With this change the
median was 20.6157 ms (-8.80 % paired, 95% group bootstrap interval -8.87 … -7.35 %).
WasmGC took 22.3332 ms, native JS on V8 4.1496 ms and the historical direct Wasm
path 75.9820 ms. The linear module shrank from 2,759,122 to 2,707,020 bytes.

A separate local integration with the full profiled passes took 5.695 ms with
private tags, 6.247 and 6.292 ms without them, 7.332 ms on WasmGC, 4.006 ms on V8
and 74.366 ms on the direct path. That integration includes other unmerged changes.
Applying this patch to the integration reproduced its two raw binaries byte for byte.

Both builds passed all 23 AST comparisons, 41,890 tokens, two API cases, three
runtime input replacements and seven mutation cases. TypeScript and 179 focused tests
passed. The new test reads the stored tag and feeds the same bit pattern back as
a NaN through a dynamic field. No edition-wide test262 score is claimed.

### On top of the Acorn stack and of main 4d79badb8 (2026-12-24)

This issue, 8674 and 8678 together, Acorn 8.16.0 parsing its own source, Node 25.9.0, x64, CPU time per parse,
median of three groups of six interleaved blocks. V8 took 5.94 ms in the same run.

| Module | Acorn stack 56a1d751e | with the three issues | Change |
|---|---|---|---|
| wasm-opt O4 | 21.19 ms, 2,093,656 bytes | 17.78 ms, 1,923,713 bytes | 16 % less time, 8 % smaller |
| O4 and branch profile from esbuild and Axios | 13.77 ms | 12.02 ms | 13 % less time |

Main has run top-level code at compile time since #9024. `src/backend/linear/live-heap.ts` copies the objects that
are left, and asks `holdsAddress` of `value-code.ts` which values refer to one. It shares its list of tags with
`isAddress`, the test in the emitted code. Without it three programs of `tests/issue-9024-evaluated-startup.test.ts` trap.
