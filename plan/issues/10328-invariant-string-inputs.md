---
id: 10328
title: "Reuse invariant primitive string inputs across loop iterations"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [9120, 10322]
---

## Problem

The dynamic clsx driver forms the same input from a numeric parameter at
every iteration.

## Implementation Plan

Inspect the prepared IR and move only proven immutable
operations under the existing first-iteration guard. Leave observable
conversions, varying reads and unsupported operations in the loop. Compare
the unmodified driver against the parent on both standalone backends.

## Results

The pre-pass IR uses an integer range test followed by an i64
remainder or an exact f64 fallback. Both feed number formatting and an
immutable concatenation. The previous loop pass could move the formatter
only if it could move its input. It could not cross the numeric choice.

Extract the operation classification from the loop walk. Test the guard
and all free inputs of both arms. Move the entire choice with its internal
definitions and rename only its inputs. Keep the conversions inside their
guard and the exact runtime binding on the fallback. Use the existing
first-pass test for each costly step. Keep owned appends in place and
move a needed literal with its original allocation site. The same
transformation applies without an integer arm for a direct native fmod.

## Checks

The loop-invariant, flat-character and new primitive input suites passed
58 tests. The new tests exercise both branches' varying inputs, an effect
in one arm, zero trips, shared literals, owned append exclusion, signed
zero, fractions, large inputs and non-finite numbers on both targets.
TS7 and Biome passed. Built the package case with IR_VERIFY_ALLOC=1.

## Measurement

Unmodified clsx 2.1.1 standalone-dynamic driver, Darwin arm64, Node
24.24.0, prepared -O4. Each of nine fresh processes rotates the parent
(f61e3ab075), this patch and JS after ten warmups. Each sample has
24,000 or 24,001 iterations with a changing seed. Compare all checksums
with JS. Report the median of the process medians of 61 thread-CPU
samples, in ns per iteration. No startup or build time included.

| Target | Parent | This patch | Faster than JS |
| --- | ---: | ---: | ---: |
| WasmGC | 71.33 | 38.88 | 7/9 |
| Linear | 54.04 | 31.04 | 9/9 |
| Node JS | 39.75 | 39.75 | — |

The WasmGC margin is small. A pre-existing Acorn validation build may
have overlapped the measurement. This driver passes strings and measures
input creation together with the library call. It does not exercise all
forms of arguments accepted by clsx. The binaries grow by 88 bytes each.
