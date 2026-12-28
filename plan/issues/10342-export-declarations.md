---
id: 10342
title: "Match generated TypeScript declarations to callable JavaScript exports"
status: in-review
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: compiler
goal: correctness
parent: 10339
assignee: "ttraenkler/codex"
---

# Match generated TypeScript declarations to callable JavaScript exports

## Problem

On both backends, `typed(2, 3)` returned 5 with a correct explicit annotation. `inferred(7, 7)` returned 49 but was declared `void`. An exported arrow returned 11 but had no declaration. Two defaulted parameters were required and `rest(...args: number[])` became a single argument. A consumer of the generated file reported TS2322, TS2305 and TS2554 twice. This is separate from the package build itself.

## Implementation Plan

- Inspect `src/compiler/output.ts`, the public adapter metadata and existing source type information at each call site. Use trustworthy inferred types or a conservative expressible type when an annotation is absent. Do not introduce a second whole-program check.
- Generate the signatures of callable named exports, preserving parameter omission and rest syntax, async return types and explicit annotations. Keep JS and TS callers aligned with the actual wrapper. Cover declarations with the same public name only once.
- Compile a strict consuming TypeScript file against the emitted declarations and exercise the same functions on standalone and linear. Include negative calls so a blanket `any` cannot satisfy the test.
- Pass the selected targets and existing export type provider at the `generateDts` call in `src/ir-option/compile.ts`. Emit declarations directly from signatures in `src/compiler/output.ts`. Remove the scan for async declarations and the regular expression that attempted to parse printed methods.

On `ea111ca3a8317f`, the review's consumer produced four errors per target with TypeScript 7.1.2 in strict mode. The same calls returned 5, 49, 11, 53 and 2 through the JavaScript wrapper on both targets.

## Result

The declaration printer now uses the selected export names and the compiler's existing type information. A required argument after a default still needs a position, so the earlier argument accepts `undefined`. A trailing default may be omitted. An export alias can be a keyword, so it gets a local declaration and a separate export specifier. A scalar fast path alone does not establish a result type when another value can also reach the caller. Such results use `unknown`.

The strict review consumer reported no errors on standalone or linear. Both runs retained the exact Wasm bytes and returned the same five values. The one-function annotated control also kept its declaration byte for byte. In a local comparison of declaration generation alone, the median cost for the nine-function review fixture was 0.033 ms before and 0.268 ms after, including the additional signature. These measurements came from 27 batches of 60 calls on a loaded machine.

Checking an inferred predicate exposed a separate loss of Boolean metadata between the numeric Wasm export and the JavaScript wrapper. Issue 10349 tracks that runtime defect.
