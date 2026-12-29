---
id: 10366
title: Improve primitive selection for repeated calls in argument loops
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
related: [9569, 10112, 10328]
---

## Problem

The two-string clsx 2.1.1 driver remains behind Bun AOT. The IR already
uses a fixed count and scalar parameters. Inside that loop the recursive
helper tests for strings first, then numbers. Its numeric version wins
the selection, so each string takes the general body with another type
test, a conversion and a concatenation with an empty string.

## Implementation Plan

Use the existing parameter evidence in src/ir/analysis/parameter-guesses.ts
and keep the entry guard and general version in function-versions.ts.
First measure a string guess for the mixed primitive helper in isolation.
Only adopt a rule backed by program evidence. Separate the primitive
conversion from ordinary numeric operations and array-like length reads.
If selection alone is insufficient, investigate the redundant work on
the proven branch. Keep a single version per function and avoid another
argument vector or duplicated conversion code.

Check the unmodified driver against its parent with the same warm-up,
process rotation and checksums. Compare inputs that include numbers,
arrays, objects and observable coercions, on WasmGC and linear memory.
Only keep measured changes with appropriate non-string controls.

## Selection experiment

Preferring strings whenever a helper tested both kinds shortened the
two-string case from 39.74 to 34.50 ns per iteration on WasmGC, but
increased the numeric control from 44.50 to 52.50 ns. Reject that rule.

Instead test a restricted identity shortcut in guess-parameters.ts.
Reuse guessedBody and the existing simplification passes on a temporary
string input, retire all temporary allocations and inspect only a
straight-line result. Require an exact string identity using local slots,
lossless wrapping and immutable concatenation with the empty string.
Reject any observable or unknown operation. If proven, use a string
guard on the numeric version's miss in function-versions.ts. Keep the
numeric version and the existing fallback. No third runtime body.

## Results

Compare c644253e40 to the guarded identity proof on 2026-12-28 at
12:07 CET on arm64 macOS. Median loop time in ms for one million
iterations of the unmodified standalone-dynamic clsx 2.1.1 driver.
Each process first runs 1,000 warm-up calls. Twelve fresh processes
per build after a discarded round, with seed and execution order
rotated. Every warm-up and timed checksum agreed. Separate Node
tracing confirmed TurboFan optimization of the JavaScript driver.

| Build | Loop ms | Launch through exit with zero calls, ms |
| --- | ---: | ---: |
| js2 --native parent | 22.284 | 6.865 |
| js2 --native change | 17.296 | 6.738 |
| Bun 1.5.0 compile | 13.645 | 18.324 |
| Node 24.24.0 | 47.066 | 54.142 |

The change won 12/12 pairs against its parent. Bun won 12/12 loop
comparisons against the change. The native executable shrank from
524,912 to 524,880 bytes. These measurements exclude compilation.

Median thread CPU ns per iteration for prepared modules at level 4,
ten warm-up rounds, 31 rotating rounds of 4,000 or 4,001 calls in
Node. Each result was checked against JavaScript. Extra control
drivers replace the two string arguments with numeric inputs, nested
arrays and a mix of values including a record with a changing flag.

| Input | WasmGC parent | WasmGC change | Linear parent | Linear change |
| --- | ---: | ---: | ---: | ---: |
| Strings | 38.25 | 28.74 | 31.99 | 28.00 |
| Numbers | 44.24 | 44.50 | 44.25 | 44.49 |
| Arrays | 247.19 | 242.69 | 205.75 | 201.45 |
| Mixed | 243.25 | 240.44 | 240.44 | 245.69 |

The linear mixed control was 2.2% slower in this sample. The string
path is the target of the improvement. The numeric tests retain their
existing specialization. The two-string modules grew by 13 and 30 bytes.

## Verification

Ten tests compare with JavaScript and inspect the dispatcher across both
backends. They require the original numeric entry, exercise recursive
arrays, non-ASCII and empty strings, count object conversions and reject
side effects, overwrites, nonempty suffixes and repeated inputs. The
seven existing parameter version tests also passed. IR_VERIFY_ALLOC was
enabled. Review prompted reuse of immutableConcat and rejecting error
message constants before reading their text.
