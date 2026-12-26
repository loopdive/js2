---
id: 9702
title: "Getters and setters on prototypes as direct calls"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9690, 9045, 8948]
assignee: "ttraenkler/claude-octane"
---

# Getters and setters on prototypes as direct calls

## Problem

A constructor whose prototype has an accessor made no struct (`inheritsCode` in `sealed-constructors.ts`), so every field of its instances was
searched, and each read or store of the property went through the generic call. In box2d these are the numbers of contact points
(`b2ContactID.key`, `Features.referenceEdge` …). Measured 2026-12-26: with the accessors rewritten as methods in the program text, box2d takes
9.9 instead of 15.1 ms per run.

## Implementation Plan

1. `analysis/object-flow/inherited-accessors.ts` (new): the getter and setter that every instance finds under a name, where one prototype has
   them before the first instance, for good. A store there gives the instance no field (`sealed-layouts.ts`).
2. `Object.defineProperty` of a name that the file spells, on an ordinary object, no longer counts as a use that can do anything to
   the object (`built-ins.ts`). The definition itself fixes the property.
3. `sealed-constructors.ts`: accessors are allowed where each function can have a body for direct calls.
4. `classes/sealed-accessors.ts` (new): what an access runs, and its lowering as a `MemberSite` beside `SealedMember`, `KeptMember` and
   `ProvenArrayMember`. Bodies, signatures and calls are those of #9045, for accessors of classes too.

Code quality: the accessors of an object are kept in the same `PropertyValues` as its properties, which removes `#cellIn`; no second
call path; a missing getter or setter is left to the generic operation on the prototype.

## Result

box2d 15.1 -> 10.2 ms per run (minimum of 3 rounds beside each other, 2026-12-26; V8 5.2). The other seven Octane programs compile to
the same bytes.

Also in this change, from the check of PR 9315: a known call (#9173) no longer publishes its argument count, which no such function reads. The
publication kept the direct entries of polymorphic methods (#8878) from being used in the whole program.

Checks: `tests/issue-9702-direct-accessors.test.ts`; 54 hand-written and 298 random programs with accessors, on classes and functions, agree with
Node.
