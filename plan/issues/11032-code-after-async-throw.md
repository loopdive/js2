---
id: 11032
title: "The compiler stops on an async function with code behind a statement that always throws or returns"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
language_feature: async-functions
goal: npm-library-support
sprint: Backlog
related: [11027]
---

# #11032 — Code behind a statement that always throws or returns

## Problem

The compiler stopped with `Cannot set properties of null (setting 'terminator')` on programs such as

```js
async function f(a, b) {
  try { await a; throw new Error("first"); } catch (error) { throw error; }
  if (b) return 1;
  return 2;
}
```

Found in the own tests of chalk (issue 11027): four of its six test files import execa, whose code has this shape, so
none of them compiled.

## Implementation Plan

`StateGraphBuilder.build` (`src/ir/async/suspending-state-graph.ts`) splits a suspending function into states. After a
block without a path to its end there is no current state. The `return` of such a block was skipped, a `br` too, and a
`br_if` was not. One test before all three replaces the one that stood at the `return`,
and `end` ends the state in place of two statements of its own.

### Acceptance criteria

- The programs of `tests/issue-11032-code-after-async-throw.test.ts` answer as in Node.
- One rule for every terminator, and no new helper.

## Result

Done as planned. A block whose terminator is reached goes the same way as before. The test's programs answer as in Node
on the WasmGC target, and each of them stopped the compiler before. Ten more programs were run in the review (a
labelled `continue`, `switch`, classes, async generators, `yield` and `await` in unreached code): all as in Node.
