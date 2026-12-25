---
id: 9043
title: "Prepared path: generator and async function declarations in a module graph"
status: done
assignee: ttraenkler/npm-corpus
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8038, 8330, 8386, 9042]
origin: "probes for #9042"
---

# #9043 — generators and async functions of a module graph

## Problem

In a program of more than one module, a top-level `function*` or `async function` had no function object. Every
generator declaration was refused ("its generator objects need its function object's prototype"), since each call reads
that object's `prototype`, and so was an async function passed as a value. An unnamed `export default function* ()` that
returns a value was refused in any module.

## Implementation Plan

- `function-declaration-values.ts`, `supportsModuleHome`: drop the exclusion of generator and async declarations. The
  prologue makes their function objects as it does in a Script. A generator needs its home whether or not it has a name.
- `source-dynamic-contracts.ts`, `sourceDynamicResult`: a generator's call answers its generator object, so its result
  is dynamic, as an async function's is.

Code quality: two special cases less.

Acceptance: `tests/issue-9043-generators-of-modules.test.ts` agrees with Node.

## Result

All rows agree with Node. A module that holds nothing but function declarations still has no initializer to make the
objects in; pull request 8836 (#8855) gives it one.
