---
id: 10091
title: "Prepared path: a program that uses Intl keeps the fast layouts of its objects"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9007, 9333, 9448]
---

# #10091: a program that uses Intl keeps the fast layouts of its objects

## Problem

TypeScript's compiler names `Intl.Collator`. Since Intl is on the IR path (#9333), js2's Intl library is a part of such a program.
The library has `var createObject = Object.create` and reads `Object.getPrototypeOf`. `functionPrototypeSurvey` (#9007) takes that
as a program that may make a function a prototype, so the program held the proxy carrier. With it, every read of a property first
asks whether the object is a proxy (61,718 calls in the compiled checker), and no object of a constructor is a wide record
(#9448). A round of seven programs took 2.0 s instead of about 1.6 s (2026-12-27, main c81924d3a).

## Implementation Plan

- `src/ir/objects/function-prototypes.ts`: the survey leaves js2's own libraries out (`isLibrarySource`). The one
  way from Intl to a function of the program is `newTarget.prototype`: a program with a `Reflect.construct` that gives a newTarget
  keeps the carrier, as before.

A known cost: `f.prototype = p`, where a parameter `p` holds a function, aborts by name also in a program with Intl. It always did
in one without Intl (the header of `function-prototypes.ts` says so); the library hid it.

## Acceptance criteria

- `tests/issue-10091-intl-keeps-layouts.test.ts`: a program with Intl holds wide records and no proxies, answers as Node, and still
  holds the carrier where its own code makes a function a prototype.
- The Intl tests pass.
