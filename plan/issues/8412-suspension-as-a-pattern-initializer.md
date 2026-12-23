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
---

# #8412 — names an array pattern binds in a frame

**2026-12-23: cured on main by #8671** (`boundPastIteration`, `dynamic-binding-pattern.ts`), which writes the names to
slots at the one place a pattern iterates. This issue's own mechanism (`frame-pattern-leaves.ts`) was never merged and is
dropped; all of its tests, async functions and async generators included, pass with main's. They stay as
`tests/issue-8412.test.ts`. What follows describes the dropped version.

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

`framePatternLeaves` (`src/ir/async/frame-pattern-leaves.ts`) is how the one arm of `lowerBindingPattern` that runs such a
`try` binds its leaves: a pattern over a dynamic value, in a generator's frame, in a program that iterates by the protocol.
Each leaf binds as it did, so a default inside the pattern reads and captures it as a value. A leaf under an array pattern
(`underArrayPattern`, beside the other questions about a pattern) is also written to a slot inside the `try`. Behind each
`try` of the pattern, a nested array pattern's own included, its name is bound to that slot's value (`iterated`, which the
pattern walk calls there). A plain value is what a closure can capture, and what each iteration of a loop has anew.

**Rejected:** giving each such name the slot of a reassigned `let` in `bindLocalName` (the first version of this change).
That arm cannot tell a literal pattern, which has no `try`, from an iterated one, and a closure cannot capture a slot: 12
programs that ran before aborted (found by the review).

**Acceptance.** `tests/issue-8412.test.ts` prints as node, the review's 12 programs among its shapes. No lost pass on the
sample. A program that compiled before keeps its bytes unless it binds such a pattern and never reads the name after it.

## Result

Measured 2026-12-22 with `prepared-census.mts --harness real` on frozen trees, base `f6e501ae14` (#8386), head the same
tree with this change.

| files | base pass | head pass | lost |
|---|---|---|---|
| all 142 files outside `for-await-of` that hold a generator or async function and declare an array pattern | 116 | 116 | 0 |
| 150 of the 2,849 other sync generator files | 87 | 87 | 0 |
| 150 of the 3,630 destructuring files without a generator | 90 | 90 | 0 |

**It wins no test262 file by itself**: none of the 442 stops at this error. It is a compiler crash on common code, and it is
in the way of the 736 `for-await-of` files with such a pattern (#8401).

**Bytes:** 336 of the 442 files compile on both trees, 228 of them with a generator or an async function; every binary is
the same. What does change: a program that compiled before because it never reads such a name after its pattern
(`var [x] = z; yield 1`) grows by the one read, 21 bytes there.

The 442 files were measured at `9c11043a22`, before nested patterns rebound their names, and not again: that step changes
only programs that crashed the compiler, and 40 pattern programs keep their hashes across it.

**What still stops, each by a named refusal and as before:** a name read before its declaration, redeclared or shadowed; a
pattern in a `for (… in …)` head; a captured name that is also reassigned; a closure held over a suspension; `await` of a
value the checker types as a union with `PromiseLike`.

The change needs nothing of #8386: main crashes on `var [x] = z; yield x` in a sync generator too. The fix was not built on
main.
