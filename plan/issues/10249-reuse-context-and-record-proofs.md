---
id: 10249
title: "Reuse typed callback and compact record proofs across Prepared regions"
status: done
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
reasoning_effort: high
feasibility: hard
task_type: performance
area: ir, compiler
goal: performance
related: [7682, 10037]
---

# #10249 — Reuse typed callback and compact record proofs across Prepared regions

## Problem

A closure that ignores excess arguments can still go through a generic dispatcher
after signature projection. A predicate on a compact record can search every
field twice even when the program fixes the identities of all possible own keys.
Both costs show up in the same parser run.

## Implementation Plan

- Teach the same proof in `typed-context-calls.ts` about projected zero-formal
  signatures. Reuse its target and allocation checks for training and emission.
  Share receiver views with the guarded call. Preserve observable arguments,
  callback order and the original dispatcher for unproven targets.
- Use the literal pool in `compact-record-shapes.ts` and the existing compact
  field plan in `literal-field-tests.ts` to reduce repeated key probes.
  Preserve the prototype check, current field value and general fallback.
- Check emitted work and native code. Compare the combination and components
  against upstream and Stock V8 on runtime-loaded Acorn 8.16.0. Train only on
  other packages. Validate trees, tokens, mutations and forced misses.
- Keep a single recognizer for each proof. Run the existing budgets, lint,
  focused tests and an adversarial review before release. Leave experimental
  variants out of the compiler when the combination fails to justify them.

## Acceptance

The optimized paths have to remove the redundant dispatcher and duplicated
key scan in emitted code. Require matching observable results on the guarded
path and fallback. Report paired timings and a control before attributing
any change in overall speed to the patch.

## Result

A fresh build of Acorn 8.16.0 with runtime input reproduced the upstream
baseline from PR 10020. Only esbuild and Axios supplied training inputs. After
the mixed signature and forced miss review fixes, retraining reproduced the
same profiles, raw module and final module as the first combined build.

At raw, O3 and O3 with branch profiles, the validation driver passed 23 exact
AST comparisons, 41,890 tokens including EOF, two API comparisons, three
method replacements and 361 mutation checks per stage. The runtime entry
also accepted 38 inputs and recovered after a rejected input in one instance.

| Per warm parse, separately instrumented | Upstream | Combined |
| --- | ---: | ---: |
| Dynamic Wasm instructions | 131,391,110 | 130,178,894 |
| Direct calls | 685,887 | 684,097 |
| Indirect calls | 7,090 | 2,004 |
| General one-argument method dispatches | 5,160 | 0 |
| Allocation instructions | 99,896 | 99,896 |
| Raw module bytes | 1,365,674 | 1,365,971 |
| O3 bytes before branch profiles | 1,161,921 | 1,162,148 |
| Final bytes | 1,279,019 | 1,279,690 |

In parseSubscripts, the compact predicate visited 71,312 keys instead of
128,916. The 6,350 absent lookups still hashed the query to check parents.
TurboFan emitted 7,008 bytes for parseSubscripts, down from 7,288, and
9,232 bytes for updateContext, up from 8,960. Across 16 matching hot
functions, the ARM64 code grew by 148 bytes and six stack references.
These are static counts. They cannot establish a speedup.

On Node 26.15.1 arm64, ten groups rotated the order of two identical
copies per lane. Each copy ran 72 warmups, 40 discarded parses and 40 timed
parses per group. Inputs were already loaded. The times below are medians.
The ratios were paired within blocks, so they differ from ratios of medians.

| Build | Wall ms | Thread CPU ms | Wall / V8 | Paired wall change | Paired CPU change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stock V8 | 7.359 | 7.060 | 1 | | |
| Upstream with profiles | 11.094 | 10.448 | 1.483 | | |
| Callbacks alone | 10.742 | 10.296 | 1.463 | -4.49% | -1.94% |
| Keys alone | 10.978 | 10.438 | 1.485 | +1.43% | -0.84% |
| Both | 10.652 | 10.263 | 1.474 | -2.60% | -1.33% |

The combination won eight groups on each metric. Its wall time MAD was
0.267 ms and its paired wall delta MAD was 1.90 percentage points. Identical
upstream copies differed by 2.89% in wall time. This run establishes a
reduction in dynamic work but does not resolve a combined speedup.

Review found two gaps in the original fixtures. One reused a record after
materialization. A fresh record now proves one inline read and two overflow
reads. A forced miss now exercises the original dispatcher with a profile.
A mixed-signature fixture ensures the receiver-only arm cannot mask another
valid tagged target. A callback that reads its argument still dispatches.
