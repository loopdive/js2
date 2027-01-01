---
id: 10812
title: Keep static LLVM imports when selecting measured call sites
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: performance
area: compiler
goal: npm-library-support
related: [10666, 10667, 10713]
---

## Problem

The native splitter admits tiny helpers with rare calls. When one measured pair
qualifies, the current selector builds the entire unit from a stricter set of
imports. A missing edge in optimized LLVM output can mean that the call was
already inlined. Removing those helpers discards successful work. A two-helper
control on fa140b988e2 lost the unrelated helper for one matching pair.

## Implementation Plan

Use one path to add external declarations and one frame size check for the
ordinary and weighted cases. Require no growth in the output layer.

Use the charged import budget only to identify candidates in
`src/native/trained-imports.ts`. Preserve the usual static imports as the base
of the proposal in `src/native/program-units.ts`. Keep the text, call-site,
transitive-call and frame guards. Compare equivalent small units with absent,
stale and partial weights. Require unselected imports and declarations to
survive, and retain the selected cold sites' inlining limits. Exercise actual
LLVM training with memory mutations. Measure code size separately from speed.

## Verification

On fa140b988e2 the regression fixture lost the definition of the peer reader.
With the fix the two units match byte for byte after removing the 181 expected
cold-site annotations. The test exercises independent fallback declarations,
a mutable global, a memory write and two training modes. All 25 tests across
four native suites passed. The output layer shrank by seven code lines.

A separate arm64 control used 136 callers of two guarded readers. LLVM 22.1.8
at -O2 inlined one reader before recording the other edge in a Mach-O object.

| Selection | Direct call sites in the caller unit | Total text bytes |
| --- | ---: | ---: |
| Static | 0 | 10,948 |
| Weighted on fa140b988e2 | 271 | 8,272 |
| Weighted with this change | 135 | 9,892 |

The hot caller matches the 64-byte static version. The 1,620 additional
bytes over the old weighted build preserve the unrelated helper at 136 sites.
This measures code generation. Full TypeScript runtime and build time remain
to be measured. There is no change to the default unweighted policy.
