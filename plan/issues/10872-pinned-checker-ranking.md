---
id: 10872
title: Pin one verified TypeScript field ranking across compiler comparisons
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
related: [10549]
assignee: ttraenkler/codex
---

## Problem

The TypeScript checker experiments on 4e8557882524 and fa140b988e28
independently produced the same 18 ordered field names. The latter
instrumented compile took 1,530.83 seconds. Repeating that phase changes
another input during compiler comparisons and delays each iteration.

## Implementation Plan

- Keep same-commit replay as the default. Add an explicit digest pin for
  build and resume, binding a trusted producer manifest and its module.
- Use the existing replay path to validate the host, harness, answer,
  instrumented module and observed ranking. Share program fingerprinting
  with native checkpoints and reject a changed graph or options before
  compiling. Preserve producer and consumer identities separately.
- Factor CLI handling to keep one build/resume path. Leave production
  inference, eligibility, timing, LLVM training and control builds unchanged.
- Verify with a real instrumented fixture, cross-commit reuse, mismatched
  evidence and resume tests. Document the distinction between fixed input
  comparisons and end-to-end retraining. No speed claim from phase timings.

## Verification

- Node 25.9.0 ran all 14 cases in
  `benchmarks/typescript-check-emit/run.test.mjs` with
  `JS2_TEST_BUN_AOT=1`. Bun AOT and Node returned the expected TypeScript
  answer. The instrumented fixture yielded the same two fields on replay.
- The independent review found a misplaced flag could be consumed as a
  directory. A single parser now checks every build directory. Tests also
  reject mixed pins, changed graphs before checkpoint reads, wrong answers,
  modified manifests and modules, and a different pin on resume.
- The native fixture checks harness behavior. It cannot establish full
  TypeScript runtime, memory or build-time improvements. Report fresh
  training separately and keep the original artifact cost with its producer.
