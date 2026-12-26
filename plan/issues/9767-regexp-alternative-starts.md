---
id: 9767
title: "Skip impossible starts of RegExp alternatives before entering the VM"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: regexp
goal: performance
---

# Skip impossible starts of RegExp alternatives before entering the VM

At 38b896af52d16, the Prepared WasmGC O4 marked driver spends about
two thirds of its samples in the RegExp interpreter. Two bytecode
programs each enter the VM 59 times on one dynamic input.

## Implementation Plan

Use the shared search in src/runtime/wasmgc/values/regexp-search-body.ts.
For ordinary scans, bound the analysis of leading alternatives and
publish a union of possible first units only when all arms require a
known unit. Preserve sticky matching, assertions, capture writes and
fallbacks. Exercise dynamic patterns and literals on both backends.
Measure the unchanged dynamic driver against the base, direct and V8.

## Implementation and checks

Both Prepared targets use a bounded walk of the right-hand chain of
choices. A positive class contributes only singleton ranges. Save
instructions and assertions of one literal unit do not move the cursor.
Any unknown arm discards the whole filter. Each bit covers one residue
modulo 32, so collisions still enter the regular interpreter. The old
exact leading-unit check and this filter share one skip-loop builder.

Regression coverage in tests/issue-9728-regexp-anchored-alternatives.test.ts
includes constructors, literals, captures, bit collisions, sticky and
global start positions, empty matches and over-budget alternatives.

Over eleven dynamic marked inputs, instrumented copies of the O4 WasmGC
module counted 2,819 to 1,618 VM entries and 38,738 to 30,430 bytecode
steps, with all assertions and accepted starts still decided by the VM.
The complete HTML matched Node for all eleven inputs on both backends.
