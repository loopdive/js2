---
id: 7861
title: "new-non-constructor.test.ts fails before testing anything: stale paths and an ill-typed fixture"
status: done
completed: 2026-12-06
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: test
area: tests
goal: ir-full-coverage
sprint: current
related: [7860, 432]
---

# #7861 — new-non-constructor.test.ts fails before testing anything

## Problem

The root-suite red list (`plan/log/root-suite-red-2026-12-06.tsv`, from the CI shard partials of runs 47632766908 and
cbeeaf7c) has `tests/new-non-constructor.test.ts` failing at load: it imports `../../src/index.js` and
`../test262-runner.js`, paths written for a subdirectory, and reads `/workspace/test262/...` by absolute path.

Once the paths resolve, `new-non-constructor`'s "guard preamble" row fails with "Empty binary". Its fixture keeps
the test262 pattern verbatim, which does not type-check: the compile reports four errors, e.g. `Math.ceil` passed to
an `isConstructor(f: number)` parameter and `new` on a non-void function. It stops before reaching the codegen path
the row guards. `tests/test262-runner.ts` compiles every test262 file with `skipSemanticDiagnostics: true`, which is
how the #432 bug was originally hit.

## Implementation Plan

Test-only, in that file:

- `new-non-constructor`: import `../src/index.js` and `./test262-runner.js`; read the test262 file relative to the
  test (`new URL("../test262/...", import.meta.url)`, as `issue-2970` does); compile the "guard preamble" fixture with
  `skipSemanticDiagnostics: true`, keeping the fixture verbatim.
Acceptance: the file loads and its 3 rows pass.

## Result

- `new-non-constructor`: 3/3.
- Left out: `tests/issue-1438.test.ts` has the same kind of stale import
  (`/workspace/.claude/worktrees/issue-1438/src/index.ts`). With it corrected, 7/9 rows pass and the two
  `getOrInsertComputed` rows fail on a real runtime error (a `WebAssembly.Exception` from
  `(map as any).getOrInsertComputed(5, cb)`). A changed root file must be green to pass the pre-push hook and the
  queue's root-tests lane, so its path fix waits for that compiler fix.

Not in this issue: `issue-5367` (native JSON provider refuses a tuple-typed `Promise.all` result; root cause reported
to the lead), `runtime-host-eval-isolation` (tests the host-eval imports #6979 S7 removed; needs a decision), and the
serial-timeout files `issue-287`, `issue-1234`, `issue-3899`.
