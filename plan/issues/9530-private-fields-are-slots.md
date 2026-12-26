---
id: 9530
title: "Private elements and instance fields of classes are slots and direct calls"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: classes
goal: performance
related: [8385, 8458, 9045, 9150, 9512]
---

# #9530: private elements and instance fields of classes are slots and direct calls

## Problem

A class whose instances are structs (#8948, #9150, #9512) must not have an instance field with an initializer or a
private name. `class Account { #cents = 0; … }`, the usual way to protect a value, therefore stays a general object,
and each read of `#cents` looks through the lists of private elements.

Measured on base `644d49311b` (PR 9373), Node 22, `wasm-opt -O3`, one read of `get balance() { return this.#b; }` in a
loop of another module: 35 ns standalone, 42 ns on linear memory.

## Implementation Plan

- **Which names.** `src/ir/classes/sealed-private-names.ts` (new) starts with every private instance field, method and
  getter as _fixed_ and gives up those that the facts do not bear out: another object reaches a use, `#x in o` asks for
  one, a method is no direct call, a getter is written, a setter exists. `sealedFacts` repeats until none is given up.
  A class is a struct only if all of its private elements are fixed and there before any code can miss them.
- **When they are there.** The walk that knows this for fields (`object-flow/constructor-fields.ts`) also marks the
  private methods, which a derived class only has once `super()` is done.
- **First values.** The fields' code is a body for direct calls of its own (`SealedCallable.fn` is the class), in the
  unit that already owns it. `SealedCallable.before` runs it before the constructor, or the parent before it in a class
  without a constructor; `SealedCall.after` runs it after `super(…)`.
- **Sites.** A fixed name is read and written by the lowering of ordinary fields. `private-elements.ts` steps aside for
  it, so compound assignment, patterns, chains and calls need no second version.
- **Reuse.** `storesPlainField` and the box around it, written out at two stores, become `storeMember` and
  `sealedStoreOperand`, which the fields' stores use too. `receivesObject`, handed through six functions, becomes `CodeFacts`.

Acceptance: same answers as the JS engine on both backends; no lookup left in the loop above; no duplicate of the
private-element lowering; Octane and Acorn compile to the same code.

## Result

| ns per read, guardKeys and freezeBuiltIns | standalone | linear |
| ----------------------------------------- | ---------: | -----: |
| before                                    |         35 |     42 |
| after                                     |        0.4 |    0.4 |

`tests/issue-9530-private-fields.test.ts` holds the cases.

## Not done

- A class with setters, private or not, stays general, as does one with a field that holds a function made for each
  instance (`next = () => …`), a static private element that its instances' code uses, or two private names with one
  text in a chain of classes.
- So does a class with `#x in o`, a private method called with a spread argument or made with default or rest parameters,
  a private generator or async method, or `super.method()`.
- A getter that a field's initializer reads makes the analysis take the object for seen, so a private field after it
  keeps the class general.
- A derived class without a constructor and without fields stays general, as before.
