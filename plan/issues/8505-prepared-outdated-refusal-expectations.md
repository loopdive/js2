---
id: 8505
title: "Tests: Prepared programs expected to refuse or abort that answer as node by now"
status: done
completed: 2026-12-23
assignee: ttraenkler/claude-lead
created: 2026-12-22
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: test
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7380, 7526, 7981, 8110]
---

# #8505 — outdated refusal expectations

## Problem (measured)

2026-12-22, main f1df84e337: 50 tests in seven files fail. Pull request checks run only the test files a change touches, so
nothing reports a refusal whose route another change has opened since.

| File | Failing | What the programs do |
| --- | --- | --- |
| `issue-7354-h2-script-binding-routes` | 36 | all answer as node: `with`, a parameter initializer, a property of the script's `this` |
| `issue-7354-h2-written-function-declarations` | 2 | both answer as node: `[f] = [3]`, a sloppy call's `this` |
| `issue-7354-m-prototype-premise` | 1 | `Object.getPrototypeOf(globalThis)` answers |
| `issue-7354-m-refusals` | 1 | `Object.assign` ends at a named run-time abort instead of a refusal |
| `issue-7354-u-abort-bodies` | 1 | a generator alone in its script refuses under another name |
| `issue-7380-prepared-production-setting` | 7 | 28 fixture programs ask for `target: "gc"`, an exception since #8110 |
| `issue-7981-prepared-receiver-layout` | 2 | not touched here, see below |

"Expected refused or aborted, got TypeError" of the first row is the test's own error: a program that never aborts
exports no `__module_init` under those options.

## Implementation Plan

Tests only; no source change.

1. A program that answers as node moves to node agreement, in the file that expected its refusal. The script-binding
   routes came to main with #8300 in the meantime; its version of that file stands. The abort rows that used
   `JSON.stringify(v)`, answered since #8363, use dynamic code (`Function(v)`).
2. The two programs that still stop assert the stop by its present name.
3. The 28 fixture programs are compiled for `standalone`, the target that replaced `gc`: they are multi-file, source-map and
   closure programs whose outcome with the self-checks off is still worth asking. Rows keep their numbers, since
   `issue-7746` names row 804. Three of them now equal another row. A byte comparison over the fixture must have this
   change on both sides.

### Acceptance criteria

- The six files pass; no program that answers differently from node is moved to anything but a report.

## Not done

`issue-7981-prepared-receiver-layout` (receiver layouts, another lane) still fails on main in two tests:

- "keeps receiver layouts for direct Get alone and alongside a guarded read": the bare mode of `directReads` ends with
  `unreachable`.
- "keeps argument views separate from this and observes writes, reassignment and reentry": `hits.size` is 0 where 3 is
  expected.
