---
id: 8681
title: "Methods of Object.prototype a member access reads, and stores on a primitive, on the Prepared path"
status: done
completed: 2026-12-23
created: 2026-12-22
updated: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: prototypes
goal: ir-full-coverage
sprint: current
related: [8643, 7561, 7693, 7732]
assignee: "ttraenkler/claude-es5"
---

# Methods of `Object.prototype` a member access reads

The Prepared path builds only the built-in families a program names. `new S().toString()` never spells `Object`, so the
realm held no `Object.prototype` and the read stopped at a named abort.

Two defects appear once more realms hold the root:

- `Symbol("foo").description` answered `undefined` in any program that holds `Object.prototype`. #8659 fixed the same
  defect on main first; this branch takes that fix and keeps only its test.
- A store such as `sym.toString = 0` aborted whenever the primitive's prototype chain held the key.

## Implementation Plan

1. **Which programs hold the root** (`src/ir/objects/source-plain-objects.ts`): `readsRootMember` asks of each member
   access the source scan already visits whether it reads a key of `OBJECT_FAMILY_ROOT_KEYS`. Such a read adds the
   `object` family. A store reads nothing and adds nothing.
2. **Stores on a primitive**: a contract `js.object.set-on-primitive` beside `js.object.set`. OrdinarySet with a
   primitive receiver calls a setter it finds and otherwise answers `false`. Both bodies share the chain lookup and the
   test of the found property (`lookupWritable`, `writableOrAnswer`), taken out of the existing Set body. The abort
   and its separate `has` probe go away.

**Reuse and removal:** no new source scan, no second copy of the Set rules, one abort removed. Three contract rows
of `native-source-objects.ts` that differed only in signature and builder become one helper (`createRow`).

**Acceptance**

- Correctness: each program agrees with node or stops at a named abort; no file of the sample that passed is lost.
- Quality: the primitive Set shares the lookup with the ordinary one, and no size budget is raised.

A string owns its `length` and every index below it, both read only, so such a store asks the string first
(`onStringIndex`, which shares the position test with the read) and never reaches the chain.

A computed key on a primitive (`"s"[k] = v`) keeps its abort.

## Results

Test262 on the IR path (`TEST262_COMPILER_PATH=ir`, standalone), 2026-12-23, this branch before it merged main 2026-12-23:

| Set | Result |
|---|---|
| 420 files of the full run 50739029976 (2026-12-21) that passed there | 420 pass |
| 96 failing ES5 files around `Function.prototype` and the root | 6 pass |

The six: `String/prototype/constructor/S15.5.4.1_A1_T2`, `String/prototype/S15.5.4_A1`, `Number/S15.7.2.1_A4`,
`Number/prototype/S15.7.3.1_A2_T1`, `Number/prototype/S15.7.4_A1`, `language/types/object/S8.6.2_A3`.

A first version made every mention of a root name, a store included, hold the root. It lost three Symbol files of the
420, which led to part 2 and to the rule that a store adds nothing.

**Still a named abort:**

- a member read as a value off a boolean whose prototype the realm does not hold (`var t = true; typeof t.toString` in
  strict code);
- a destructured root method (`var { toString } = {}`) and `"toString" in o`: only member accesses make a program hold
  the root.

**Review** (2026-12-23, a second agent, 126 programs against node and main): one blocking finding, a store to an index
inside a string ran a setter of the chain. Fixed, with a test.

Five cases of `tests/issue-7354-m-refusals.test.ts` expected the abort this change removes (every data key of
`Object.prototype` read off an object, `valueOf` off a Boolean); they compare with node now.

Found on the way: `BigInt("1").toLocaleString` answered `Object.prototype`'s function where a program holds the root,
on main too. The BigInt family pins the prototype's own members now, as the other wrapper families do
(`native-realm-requirements.ts`); a call of it still ends at a named abort.
