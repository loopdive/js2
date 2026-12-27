---
id: 9707
title: "Prepared path: charCodeAt and codePointAt behind one test where a program may change them"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [8624, 9296, 9614]
---

# #9707: charCodeAt and codePointAt behind one test

## Problem

Where no code can change `String.prototype`, `text.charCodeAt(i)` is the algorithm itself (#8624). TypeScript's compiler writes
under computed keys, so that proof fails, and each unit that its scanner reads took the read of the method, the general read
behind it, the comparison with the realm's method, the kinds of the receiver and its ToString.

## Implementation Plan

- `direct-string-calls.ts`: without the proof, the test of the receiver asks the entry of String.prototype, too
  (`findsRealms`), and only for the two methods that read a unit: finding those takes longer than running them, and their
  algorithms are short enough to stand at the call twice.
- The test runs where the callee is read, before the arguments, like the read it stands for. Where it fails, the call is the
  general one, whose receiver may still be a string.
- `isRealmFunction` is the comparison that `identityTest` made for each of its ids.

Acceptance: `tests/issue-9707-guarded-string-calls.test.ts` agrees with node on odd positions, other receivers, and methods that
are replaced, deleted, hidden behind a getter or changed by the argument; `tests/issue-8624-*.test.ts` stay green. Code quality:
one way for proven and tested methods, no new runtime function.

## Result

TypeScript 5.9.3, scan, parse and bind, best and median of five processes per build, alternating, 2026-12-26: 653 and 656 ms
before, 632 and 639 ms after.

Tried and left out: inlining the smallest runtime functions (`__js_undefined`, `__same_read_builtin`) at compile time with
Binaryen. V8 does it already: no measurable change.
