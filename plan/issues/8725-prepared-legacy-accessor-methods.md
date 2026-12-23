---
id: 8725
title: "Object.prototype's __defineGetter__, __defineSetter__, __lookupGetter__ and __lookupSetter__ on the Prepared path"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8596]
assignee: "ttraenkler/weak-refs"
loc-budget-allow:
  # 2026-12-23 (#8725): +12 lines, the four method names, their type and their selector row beside the other
  # Object.prototype methods. The catalog is one table; the algorithms have their own module.
  - src/runtime/contracts/native-realm-catalog.ts
---

# Object.prototype's legacy accessor methods

§B.2.2.2 to §B.2.2.5. The catalog lists the four methods on `Object.prototype`, but none has an algorithm: each is an
`unavailable` function object whose call is the run-time abort.

## Implementation Plan

### Measurement

Standalone, `TEST262_COMPILER_PATH=ir` with the real harness (`scripts/ir-census/prepared-census.mts`), run on
2026-12-23 at main `39e4cc268c`: 64 test262 files name one of the four methods. 54 of them are the methods' own
folders in `built-ins/Object/prototype/`: 8 pass (only `length` and `name`), 46 fail. Of the 10 others none passes.

### Target structure

- `src/ir/program/dynamic-legacy-accessors.ts` (new): the four algorithms as one table with two rows of code, `define`
  and `lookup`, each with the descriptor field (`get`, `set`) as its parameter.
- They run on the steps `Object.defineProperty`, `Object.getOwnPropertyDescriptor` and `Object.getPrototypeOf` already
  have (`objectStatic`), so a proxy's traps, the attribute checks and the TypeErrors have one implementation.
- `native-realm-catalog.ts`: the names join `NATIVE_OBJECT_PROTOTYPE_METHODS`. A realm holds each alone, where a key
  names it, so a program that asks `hasOwnProperty` holds none of them. `SINGLY_HELD_PROTOTYPE_METHODS` lists methods
  instead of prototypes for that.
- Shared instead of copied: `slotValue` moves from `dynamic-proxy.ts` to `dynamic-index-loop.ts`, `requireCallable` is
  split out of the collections' callback check, `createDataProperties` out of `dataObject`.
- `intrinsic-prototype-writes.ts`: `__defineGetter__` and `__defineSetter__` write the member that their first operand
  names, as `defineProperty` does with its second. One map holds the operand's position for all three.

### Acceptance criteria

- The methods' own files pass except for causes outside the algorithms, each named below.
- No control file loses its pass.
- Quality: no second implementation of a descriptor, define or prototype step; getter and setter share their code.

## Result

Same settings, 2026-12-23, this branch on main `39e4cc268c`:

| Files | Before | After |
| --- | --- | --- |
| the four methods' folders (54) | 8 | 46 |
| other files that name a method (10) | 0 | 2 |
| control: random files that passed on main (71 run, 5 skipped) | 71 | 71 |

Bytes, 19 small programs without the methods, against `39e4cc268c`: 18 keep their size. 11 of these differ by their
content, because the new catalog rows move later selector numbers. One program grows by 244 bytes (a proxy with traps
that take a key the source does not spell): its realm holds every named method, now these four too.

`tests/issue-8725-legacy-accessors.test.ts` compares with node. Two older tests used `__defineGetter__` as the example
of a member the realm lacks; they use `__proto__` now. The write `Number.__defineGetter__("isNaN", …)` in the test of
#7350 now runs, and the call of `Number.isNaN` after it agrees with node.

## Limits

- `prop-desc.js` of each method (4 files): `verifyProperty` asks for an own property of `Object.prototype` under a key
  that is no constant, which is the named abort for every method of `Object.prototype`.
- `lookup-proto-get-err.js` and `lookup-proto-proto-err.js` (4 files): `Object.create` of a proxy, issue #8596.
- `__lookupGetter__` and `__lookupSetter__` abort by name where the walk reaches `Object.prototype` and does not find
  the key, by the same rule, when the key is no constant. They also do with a literal key when the method is held or
  reached by `call` or `apply` (`Object.prototype.__lookupGetter__.call({}, "zz")`), and without an argument.
- Also named aborts: a String object as the receiver with a key that may be an index; a Symbol receiver; a revoked
  proxy (node throws a TypeError); a direct call on a primitive; `Object.__defineGetter__("keys", f)` on `Object`.
- The remaining files outside the folders need private names (4), direct `eval`, a captured top-level binding, members
  of the global object, and one more abort in `staging/sm/extensions/es5ish-defineGetter-defineSetter.js`.
