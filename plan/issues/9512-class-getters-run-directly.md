---
id: 9512
title: "Reading a getter of a class is a direct call, which the compiler puts into the caller"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: classes
goal: performance
related: [9045, 9150, 9190, 9505]
---

# #9512: getters of classes

A method of a class whose instances are structs is a direct call (#9045, #9150), small enough to go into the caller. A
getter was none: one getter kept all instances of its class general objects, so even its plain fields were slow.

A second cause hit the same programs: a build with `guardKeys` (#9190) made no structs at all.

## Measurements

2026-12-25, on `0732412345` (claude/train-speed-2), Node 22, 4-core cloud container, best of five, ns for one read in a
loop of another file. `a.balance` with `get balance() { return this.b; }`, and the method `a.balance()` for comparison:

| Read           | standalone, before → after | linear, before → after |
| -------------- | -------------------------- | ---------------------- |
| getter         | 35 → 0.4 to 0.6            | 42 → 0.4 to 0.7        |
| the same, `guardKeys` | 32 → 0.4 to 0.6     | 42 → 0.4 to 0.7        |
| method         | 0.4 → 0.4                  | 0.4 → 0.4              |
| method, `guardKeys` | 15 → 0.4              | not measured → 0.4     |

## Implementation Plan

No new way to call: a getter is one more kind of place at which `SealedMember` finds a key, and its body is one of
`sealedBodies`, called with `runBody`.

1. **Which getters** (`sealed-constructors.ts`, `gettersOf`). An instance can be a struct if every accessor on its
   prototypes is a getter that its class defines, that stays the only thing under its name, and that has a body for direct
   calls. Setters, accessors added by `Object.defineProperty`, computed names and private names keep the class general as
   before. The chain test that `keepsInherited` had is now `settledPrototypes`, which both ask.
2. **What a read runs** (`sealed-facts.ts`). `SealedAccess.getters` names the function by receiver, and the bodies of the
   program include them.
3. **The read** (`sealed-members.ts`). `places()` replaces the two halves of `slots()`: a place is a slot or a getter.
   Receivers that all run one getter need no test.
4. **Parents** (`object-flow/objects.ts`). A property that a definition makes is there whatever a prototype has: the fixed
   `prototype` of a parent class counted as an obstacle to that of the child, which gave instances of a derived class two
   prototypes and kept their inherited methods from being direct calls.
5. **`guardKeys`** (`known-types.ts`). Under a key that the source does not spell the analysis already expects any value or
   none, and the guard only turns a value into none. The one place where it knows a key that the guard does not is the
   variable of a `for…in`; with `guardsKeys` it takes that for any key.

Quality: no second dispatch over receivers, no copy of the chain test, no new instruction.

## Acceptance criteria

- [x] The answers are the engine's with fields, methods, other objects, null and primitives at one access.
- [x] A class whose getter can change stays general and answers as before.
- [x] A guarded build has structs and still finds no built-in under a computed key.
- [x] Both backends.

## Checks

- The speed guard (Octane and Acorn, both backends) reports "same code" for every program against `0732412345`.
- A review with fresh context ran about 170 programs against the engine, changing, shadowing and deleting getters, with
  mixed receivers and with guarded keys: no wrong answer that the base does not give. It found needless branches in the
  first version of `alternativeAt` and `gettersOf`, stale comments and a missing test for derived classes; all are fixed.

## Not included

- Private fields (`#x`) keep a class general: they are the next step.
- Setters.
