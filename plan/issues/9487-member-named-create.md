---
id: 9487
title: "Prepared path: writing a member named `create` makes no program hold proxies"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: compiler
goal: performance
related: [9007, 9296, 9374]
---

# #9487: a member named `create`

## Problem

A program that takes `Object.create` as a value and reads `getPrototypeOf` may make an object whose prototype is a
function, and gets the proxy carrier for it (#9007). A program with proxies asks string, number, boolean, bigint, symbol,
function and proxy in turn at every property read, and the fused read is gone.

The survey takes any member named `create` that is not called for that value. TypeScript's checker has one:
`BuilderState2.create = create;`. That is a write, which hands out nothing.

## Implementation Plan

`functionPrototypeSurvey` (`src/ir/objects/function-prototypes.ts`) no longer counts a member that is only stored into. It
asks the existing `isStoreOnlyTarget`; a logical assignment reads the member and still counts. An assignment pattern that
takes `create` from `Object` (`({ create: ns.create } = Object)`) counted only by the name of its target, so `memberName`
now reads the pattern's key, as it does for a declaration. That also covers `({ create: ns.make } = Object)`, which
stopped with an abort before.

Not covered: `ns.create = Object["cre" + "ate"]`. It worked only because the target has that name; under any other name the
program stopped before, and it stops now.

Acceptance: a program that writes `ns.create` and reads `Object.getPrototypeOf` holds no proxies; the bundler programs of
#9007 and #9374 keep their results.

## Result

TypeScript's whole checker (5.9.3, `scripts/typescript-compiler`), compiled on 2026-12-25 with speed train 1 (PR 9297), wide
records (#9448) and pending function objects (#9471), before and after this change. Median of the later rounds, three runs
each in turns; one round checks seven programs, and all answers are Node's.

| | before | after |
|---|---|---|
| one round | 2.99–3.06 s | 1.89–2.01 s |
| module | 47.9 MB | 34.4 MB |
| compile time | 1555 s | 1192 s |

V8 takes 0.41–0.48 s for the same round. Main alone cannot compile the whole checker yet (memory, #9290).
Nothing else in the survey had to change; there was nothing to simplify beyond reusing `isStoreOnlyTarget`.
