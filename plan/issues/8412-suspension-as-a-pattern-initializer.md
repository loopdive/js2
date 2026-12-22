---
id: 8412
title: "Prepared IR path: an array pattern declared in a generator's or async function's body throws an internal error"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [8038, 8109, 8333, 8386, 8401]
# 2026-12-22 (#8412): from-ast.ts holds `bindLocalName`, the one place that chooses a name's storage; the rule is one more
# case of its slot arm.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #8412 — names an array pattern binds in a frame

## Problem

`function* g(z) { var [x] = z; yield x; }` neither refuses nor compiles: `compile` throws
`IrProgramDriverInvariantError: missing-value-definition: value 7 is live into the entry state`. Reproduced on main
`adcc447cba`. The review of #8386 found it as `var [c] = yield 1`; the `yield` plays no part. Every declared array pattern
whose names are read later fails, in a generator, an async function or an async generator, also in a `catch` clause or a
loop head. The assignment form `[x] = z` works.

**Cause.** An array pattern runs in a `try` that closes its iterator (`iterateDynamic`, #8109). `bindLocalName` binds a name
nothing reassigns to the SSA value itself, which is defined inside that `try`. In a frame the code after the `try` is
another state, and the state graph has an edge into it past the handler, on which the value has no definition.

## Implementation Plan

In a generator's frame a name that a leaf of an array pattern binds takes the slot a reassigned `let` takes; a slot is
kept by the frame. One more case in `bindLocalName`, no new storage. Object patterns have no `try` and stay as they are,
as do functions without a frame.

**Acceptance.** `tests/issue-8412.test.ts` prints as node. No lost pass on the sample; a generator that compiled before
without such a pattern keeps its bytes.

## Result

Measured 2026-12-22 with `prepared-census.mts --harness real` on frozen trees, base `f6e501ae14` (#8386), head the same
tree with this change.

| files | base pass | head pass | lost |
|---|---|---|---|
| all 142 files outside `for-await-of` that hold a generator or async function and declare an array pattern | 116 | 116 | 0 |
| 150 of the 2,849 other sync generator files | 87 | 87 | 0 |
| 150 of the 3,630 destructuring files without a generator | 90 | 90 | 0 |

**It wins no test262 file by itself**: none of the 442 stops at this error. It is a compiler crash on common code, and it is
in the way of the 736 `for-await-of` files with such a pattern (#8401) and of parameters bound inside a frame.

**Bytes:** 336 of the 442 compile on both trees, 228 of them with a generator or an async function; every binary is the
same. Four small generators that declare an array pattern and compiled before, its names read inside a loop or not at all, are
the same too.

The change needs nothing of #8386: main crashes on `var [x] = z; yield x` in a sync generator too. Only one of the tests
uses an async generator.
