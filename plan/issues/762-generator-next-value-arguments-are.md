---
id: 762
title: "- Generator .next(value) arguments are silently ignored"
status: done
completed: 2026-12-25
created: 2026-03-22
updated: 2026-12-25
priority: medium
feasibility: easy
goal: async-model
sprint: Backlog
depends_on: [680]
test262_fail: ~50
files:
  src/codegen/expressions.ts:
    breaking:
      - "generator .next() argument handling — currently dropped"
---
# #762 -- Generator .next(value) arguments are silently ignored

## Status: ready

## Problem

When calling `generator.next(value)`, the argument is dropped (`expressions.ts:10431`). The ES spec requires that the argument becomes the result of the `yield` expression inside the generator:

```javascript
function* gen() {
  const x = yield 1;  // x should be whatever .next(value) passes
  console.log(x);     // currently: undefined (argument dropped)
}
const g = gen();
g.next();       // { value: 1, done: false }
g.next("hello"); // x should be "hello", { value: undefined, done: true }
```

This affects coroutine patterns, async/await desugaring, and redux-saga style generators.

### Fix approach

**Standalone mode** (state-machine generators, #680):
1. Add a `$sent_value` field to the generator state struct
2. `.next(value)` stores the value in `$sent_value` before resuming
3. `yield` expression reads from `$sent_value` after resumption

**JS host mode** (current host-backed generators):
1. Pass the argument through to the host `__gen_next` import
2. Store it so the resumed generator function can read it

Both modes should support .next(value) — fix whichever mode is active.

## Complexity: S

## Acceptance criteria

- `generator.next(value)` passes value as the result of the corresponding `yield` expression
- `generator.next()` (no argument) produces `undefined` as the yield result
- Works with yield in loops and conditionals

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, its repro `tests/fixtures/closed-issue-repros/762.js` agrees with Node on standalone (`tests/issue-9516-closed-issue-repros-3.test.ts`).
