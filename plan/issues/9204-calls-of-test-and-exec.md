---
id: 9204
title: "RegExp test and exec without looking up test, exec and lastIndex"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: regexp
goal: standalone-mode
sprint: current
related: [8988, 9152, 7756]
---

# #9204: calls of `test` and `exec`

## Problem

`/^foo/.test(words[i])` spends about half its time in look-ups by name: `test`, then `exec` in RegExpExec, then `lastIndex`,
each behind the tests of every kind of receiver. Only a call whose argument was a literal or a plain local had a short way
(`js.object.try-regexp-test`), since the method is read before the argument runs, and an argument may change it.

## Implementation Plan

- `src/runtime/wasmgc/values/regexp-test-probe.ts`: the probe's checks become two shared parts, "the methods are the realm's"
  and "`lastIndex` is a small integer". Two more helpers are made of them: `js.object.own-regexp-method`, which gives the
  realm's `test` or `exec` before the argument runs, or `null`, and `js.object.regexp-start`, where `exec` begins.
- `src/ir/regexp/regexp-method-call-lowering.ts`: for `test` and `exec` with one argument. The callee is that method, or a
  [[Get]] where there is none. Behind the argument the checks run again; if they fail, the callee from before is called.
- The older way for plain arguments goes (`lowerPureStringCandidate`), as the new one covers them.

Acceptance: every order of effects stays; Acorn, which used the older way, does not get slower. Quality: one set of checks for
the three helpers, one lowering for both methods.

## Result

Microseconds per pass over 15,000 characters, Node 22 on a shared cloud machine, before is #9152:

| Stage | Before | After | Node 22 |
| --- | ---: | ---: | ---: |
| 600 calls of `/^foo\(.*\)$/i.test(lines[i])` | 88 | 41 | 13 to 16 |
| `while (re.test(text))`, 300 matches | 53 | 34 | 35 |
| `exec` in a loop, 300 matches | 95 | 82 | 44 |

Acorn parses itself in 31 ms before and after; its module grows from 1,814,032 to 1,816,697 bytes.
