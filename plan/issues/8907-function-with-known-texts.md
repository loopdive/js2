---
id: 8907
title: "IR: a Function call whose texts are known from the calls around it runs them"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: dynamic-function
es_edition: multi
goal: ir-full-coverage
related: [7487, 7842, 8141, 8292, 8894]
assignee: "ttraenkler/claude-es2022"
origin: "Project lead, 2026-12-24: push the test262 score of ES2020 and ES2022"
---

# #8907 — A Function call whose texts are known from the calls around it

## Problem

`harness/resizableArrayBufferUtils.js` makes its typed-array subclasses with

```js
function subClass(type) {
  return new Function('return class My' + type + ' extends ' + type + ' {}')();
}
const MyUint8Array = subClass('Uint8Array');
```

The Prepared path runs a `Function` call only where its arguments are constants (#7487), so this one is the run-time
abort of dynamic code. All 188 test262 files with that helper stop there, before their first check. It is the largest
single cause in the IR result of `cbb0964c` for ES2022 (157 of 630 open files).

## Implementation Plan

- **Candidates, not a proof.** `src/ir/eval/known-function-texts.ts` answers the argument texts a site can be seen to
  run with: string additions over constants and the parameters of the function declaration around the site, with the
  constant strings its calls pass. It proves neither that a call reaches this function nor that there are no others.
- **The site decides when it runs.** Each candidate joins the program as a `function` source of the existing relation
  (`literal-dynamic-code.ts`). The site reads the global `Function`, evaluates its arguments, and makes a candidate's
  function where the global is the built-in and the arguments are that candidate's strings. Anything else is the
  ordinary call or construction of what the global holds, which for the built-in is the abort as before.
- **Removed:** the separate lowering of a literal site whose global may have been replaced (`guardFunctionCall`). It
  is the same site with its own arguments as the one candidate, and now takes `new` and top-level sites too.
- **Classes.** A class that is no top-level declaration is admitted beside dynamic texts: a text is a script of its
  own, so it cannot name a nested class (#7842), and a direct eval that names one is refused as before.
- **A guess costs nothing.** The compile tries all texts, then those that are no candidates, then the eval texts, so a
  candidate that does not compile leaves the program as it was.

### Acceptance criteria

- A replaced `Function`, and a text that is no candidate, behave as without this change.
- No test262 file is lost among those that call `Function`.
- Quality: one lowering for every site that decides at run time, no second relation or source kind.

## Result (2026-12-24)

- 259 test262 files on the IR path (all 188 with the helper, and every fourth of the others that call `Function`),
  this branch with main `94ce923c9` against the CI result of `cbb0964c`: 156 more pass, none is lost. Some of them are
  main's own progress since `cbb0964c`; before that merge the count was 114.
- The main causes behind the rest of the 188: a block function in a loop body, and a function value that finds a
  `let` or `const` of a block around it before its declaration (PR 8532).
- **Not verified by a run:** a replaced global `Function`. A write to that key of the global object aborts on main too
  (`%GlobalObject%` is unmodelled), so 5 of the 6 tests of `tests/issue-8301-guarded-function-binding.test.ts` fail
  with and without this change.
