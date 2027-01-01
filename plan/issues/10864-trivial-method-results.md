---
id: 10864
title: Avoid excess argument allocation for proven trivial methods
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: compiler
goal: npm-library-support
related: [8646, 10549]
assignee: ttraenkler/codex
layer-budget-allow-output:
  count: 137
  reason: "2027-01-01: Equal-return slot groups, proof of the lifted target reload and the matched vector arm, and cache invalidation need linear-only code. Existing dynamic arms remain necessary for all misses. Both type checks and results use one slot test and slot placement stays in FunctionTable."
---

## Problem

The native TypeScript 5.9.3 training profile retained 392,334 target
counts at the unary arm of the two-argument method dispatcher. Of those,
256,821 went to two bodies that just return the first argument or
undefined. The arm reserves two heap blocks for the excess argument.
This observation selects a case to investigate, not a proof of purity.

## Implementation Plan

Use exact target identity and the complete generated body to recognize
a side-effect-free return. Keep argument evaluation and the original
fallback for every other target. Restrict changes to the proven calling
convention, preserving the receiver, exception and argument state.
Exercise matching and nonmatching targets, mutation, extra arguments
and thrown effects on the real compiler. Compare emitted work and size
with the same cases before the change. Measure the complete checker
separately before claiming an end-to-end speedup.

## Quality criteria

Keep all slot arithmetic in linear lowering. Reuse FunctionTable's canonical
signature groups, the dispatcher's existing signature and receiver checks,
and its original miss arm. Share slot placement across both table regions.
The number of guards must stay bounded independently of the number of
matching functions. Keep the table layout of separate libraries intact.

## Verification

On 1f04a92fd0c2 and this change, the program in
`tests/issue-10864-method-results.test.ts` completed under Node and in
both emitted modules. The uninstrumented linear module also ran after
native LLVM compilation on Darwin ARM64. Separate instrumented copies
entered the dispatcher seven times on both revisions. Entries into the
array and vector allocation helpers fell from seven each to four each.
The identity and undefined bodies went from two and one entries to zero.
Both effectful targets still ran twice. The linear module grew from
124,536 to 124,624 bytes and native text from 130,748 to 130,792 bytes.
Both executables occupied 226,880 bytes. WasmGC was byte-identical at
87,158 bytes. No checker speed or retained-memory result follows from
these counts.

The negative probes reject a different target after a spill, a different
vector and an unexpected target load. The cache regression in
`tests/issue-9375-linear-code.test.ts` changes the dispatcher registration
while holding the instruction bodies fixed.

The six focused suites passed 62/62 on the original base and again
after fast-forward to c264bca38cd7. Before that update, the scoped
test262 run passed 49 Function.prototype.call and 23 arguments-object
10.6 files on each of Linear and WasmGC. File names, execution through
IR and actual test entry were checked in the four result manifests.
