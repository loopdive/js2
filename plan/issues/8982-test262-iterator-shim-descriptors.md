---
id: 8982
title: "test262 runner: the `Iterator` shim copies the statics with their descriptors"
status: done
completed: 2026-12-24
assignee: ttraenkler/session-e
created: 2026-12-24
updated: 2026-12-24
priority: medium
horizon: s
feasibility: easy
task_type: bug
area: test262
language_feature: iterator-helpers
goal: ir-full-coverage
sprint: current
related: [6492, 5254, 8361]
---

# #8982 — the test262 `Iterator` shim makes the copied statics enumerable

## Problem

`built-ins/Iterator/concat/prop-desc.js` fails on the Prepared path. The compiler's own `Iterator.concat` has the right
descriptor (writable, not enumerable, configurable); the shim the runner puts before a test that names `Iterator`
(`scripts/test262-iterator-binding.mjs`) copies it by assignment, which makes the copy enumerable.

## Implementation Plan

- Copy each static with `Object.defineProperty` and the intrinsic's own descriptor. Nothing else in the shim changes.
- Acceptance: `concat/prop-desc.js` passes, and no test262 file that gets the shim is lost on the Prepared path.


## Result

Own runs of 2026-12-24 on the Prepared path, together with #8978:

- `Iterator/concat/prop-desc.js` passes.
- On main 6e6e76c181, 1,107 files (the ES2026 files outside Temporal, and files on iterators and async functions): 900
  pass, and every one that does not also fails on that main.
