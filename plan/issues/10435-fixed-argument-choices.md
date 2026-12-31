---
id: 10435
title: Prove which values a private argument selection can return
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [10376, 10374, 10366]
---

## Problem

The variable string control of clsx 2.1.1 at e44461479d takes
12.681 ms for two million calls against 11.289 ms for Bun compile.
The private scalar version has a guard inside a loop even when
every call site passes text. A single string-only site is only a
hint. Another call sharing the same private body may pass anything.

## Implementation Plan

Use the call inventory in src/ir/passes/scalar-arguments.ts to
distinguish a hint from a proof across all direct callers of each
fixed-arity version. Inspect what the argument selection yields
including missing values. Use that proof in the existing guarded
call transformation in src/ir/passes/string-identity.ts. Share the
choice analysis and avoid duplicating specialization, arithmetic,
guard construction or lookup logic. Limit the proof to cases where
the inputs and all possible results can be accounted for. Preserve
effects, exceptional paths, allocation accounting and the existing
mixed call fallback. Keep code growth bounded without more versions.

Check the IR and compare both targets with Node for empty and variable
strings, mixed and repeated sites, invalid indices and observable
conversions. Measure the same rotating clsx workloads against the
previous native build, Node and Bun. Check numeric, array and mixed
controls and inspect binary size. Keep only a repeatable improvement.

## Results on 2026-12-29

The compiler distinguishes a hint from a proof for each private copy.
Only if all sites pass text does the new analysis track choices of
those parameters and missing values. If an arm already established the
truth of the exact operand, the existing string identity guard can use
the same condition. Constant folding takes the hit arm and removes the
unreachable call. A different index, another caller with a non-string
argument or a test of a different value still requires a dynamic guard.

Median milliseconds on arm64 macOS for unmodified clsx 2.1.1. Parent
is e44461479d. Both js2 revisions use --native. Bun runs the output of
bun compile. Node runs the JS driver. Independent Node traces show
TurboFan OSR for both string drivers. The comparison excludes builds.
Loop rows exclude startup and 1,000 warm-up calls. Launch rows time a
fresh process to exit with zero calls. Each combination discards one
round. The remaining rounds rotate process order and change the seed.
All 592 measured processes agreed on warm-up and timed checksums with
an independent calculation of the expected lengths.

| Input | Calls | Parent | Change | Bun 1.5.0 | Node 24.24.0 | Wins vs parent | Wins vs Bun | Wins vs Node |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Standard | 1,000,000 | 5.598 | 4.236 | 7.416 | 22.863 | 23/24 | 24/24 | 24/24 |
| Varying | 1,000,000 | 6.174 | 4.712 | 5.981 | 14.917 | 24/24 | 24/24 | 24/24 |
| Standard | 2,000,000 | 11.330 | 8.114 | 13.835 | 44.533 | 24/24 | 24/24 | 24/24 |
| Varying | 2,000,000 | 12.253 | 9.281 | 11.256 | 29.069 | 22/24 | 21/24 | 24/24 |
| Numbers | 100,000 | 2.362 | 2.369 | 2.702 | 3.573 | 3/12 | 11/12 | 11/12 |
| Arrays | 100,000 | 9.771 | 9.919 | 4.572 | 5.663 | 5/12 | 0/12 | 0/12 |
| Mixed | 100,000 | 10.837 | 10.995 | 4.627 | 6.629 | 2/12 | 0/12 | 0/12 |
| Standard | Launch | 3.001 | 2.903 | 8.847 | 26.285 | 6/8 | 8/8 | 8/8 |
| Varying | Launch | 2.818 | 3.075 | 8.684 | 25.985 | 1/8 | 8/8 | 8/8 |

The standard driver passes "button-" plus the seed modulo seven, then
"npm". The varying driver alternates the first argument with empty
text and the second with "ab🐦". The numbers control passes seed plus
index, then five. The arrays control passes [input, 0, false] and
[index % 2, "npm"]. Mixed alternates an array and a number alongside
an object with one fixed and one changing field.

The new string paths beat the parent in 93 of 96 pairs, Bun in 93
and Node in all 96. The three control drivers produced identical
native machine code and byte-identical WasmGC and linear modules to
the parent. Their timing differences reflect run-to-run variation.
The numeric lead was already present. Both competitors still win all
array and mixed pairs. The eight-round launch samples disagree in
direction. Each new native string executable grew by 32 bytes.

On the standard driver, prepared WasmGC shrank from 67,891 to 39,998
bytes and linear from 97,217 to 59,833. The varying driver went from
68,459 to 40,618 and 98,567 to 61,053 respectively. All ten Wasm
modules and the two native string instruction sections produced by the
reviewed implementation matched the prototype. Timings above use the
reviewed implementation.

## Verification

TypeScript 7 and all 96 tests in six focused files passed with
allocation verification enabled for the tests. Coverage includes
two different callers sharing a private version, exactly one observable
object conversion, throwing conversions, empty strings, out-of-range
indices and the difference between undefined and the empty text
returned by the conversion. No full local Test262 run.

## Integration follow-up

When static brand calls fold, text can already have a string version.
In src/ir/passes/guess-parameters.ts apply the existing identity proof to
the simplified string body for direct callers. Keep entry fallback guards
limited to numeric versions. Check both choices on their original
sources and in the integrated program with the brand and array changes.

The separate regression uses the truth of an object before a recursive
walk. The same test on 32804bec29 left one call on both backends. Both
now remove it and return the same result as Node. The numeric fallback
and closure filter are unchanged. Independent review found no blocker.
