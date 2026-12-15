---
id: 8005
title: "Prepared IR path: Reflect.get, Reflect.set, Reflect.deleteProperty and Reflect.ownKeys over the realm's member access (§28.1; ES2015 §26.1)"
status: done
assignee: ttraenkler/claude-ir-reflect-rest
created: 2026-12-15
updated: 2026-12-15
completed: 2026-12-15
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7979, 7579, 7574, 7710, 7471]
loc-budget-allow:
  # 2026-12-15 (#8005): +1 line, the `js.object.own-keys` row beside its two sibling own-key list rows in the
  # contract table (one row per realm-served contract is the table's shape).
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8005 — Reflect's member functions on the Prepared path

## Problem

#7979 made `Reflect` a realm global on the Prepared path (`TEST262_COMPILER_PATH=ir`, standalone) with 8 of its 13
functions native. The other five are function objects whose call is the realm's named run-time abort ("call through a
value of a built-in the realm cannot call"). Measured on main c1a6f781 (census `--harness real`, every ES2015 file
under `built-ins/Reflect/`, 153 files): 92 pass; 44 of the 61 others stop at that abort (`get` 7, `set` 14,
`deleteProperty` 6, `ownKeys` 8, `setPrototypeOf` 8, one `preventExtensions` file through `deleteProperty`).

## Implementation Plan

Measured yield before coding (main c1a6f781, the 153 files): 44 files abort at a non-native Reflect function; of
these, `get` / `set` / `deleteProperty` / `ownKeys` are 36.

Target structure, each piece beside its siblings:

- `src/ir/program/dynamic-member-access.ts`: Reflect.get, Reflect.set and Reflect.deleteProperty are the member access
  of their object target by a computed key (`computedAccess`, ToPropertyKey at the access, the realm's [[Get]] /
  [[Set]] / [[Delete]], the unheld-member and Symbol-key guards). The access site (`MemberSite`) carries what was
  implicit in the instruction kind: a write's value and what its failure is (`ignore` for sloppy PutValue, `throw` for
  strict, `answer` for Reflect.set's Boolean), and a read's Receiver. `computedMemberAccess` is the one entry that the
  three `dyn.member_*` legalizations and Reflect share. The dead `label` field goes.
- `src/ir/program/dynamic-reflect.ts`: `get`, `set`, `deleteProperty`, `ownKeys` as `Steps` beside the others. The
  optional trailing argument (Reflect.construct's newTarget, Reflect.get's Receiver, Reflect.set's Receiver) is one
  helper, `withOptional`, which construct now uses too.
- `ObjectStaticBuilders.memberAccess`: the member-access builders reach the algorithms as `functionOperations` does.
- Reflect.ownKeys: a third own-key list contract `js.object.own-keys` (every own key, Symbols included) beside
  `own-names` and `own-enumerable-names`: one table `OWN_KEY_LISTS` (`native-realm-arrays.ts`) names what each lists
  and which held receivers it must refuse (`partialOwnKeys`, Object integrity's complete set), and
  `buildOwnPropertyNamesDefinition` takes the key filter instead of `enumerableOnly`.
- `src/shared/intrinsic-prototype-writes.ts`: `Reflect.set(x, "k", v)` and `Reflect.deleteProperty(x, "k")` are writes
  of `k` (as `Object.defineProperty(x, "k", …)` is); a non-constant key, an alias of `Reflect.set`, or `Reflect`
  escaping as a value may install an unspelled member.

Reuse: no MOP operation is written twice. The access chain, the key conversion, the guards and the realm calls are the
member access's; the own-key walk and its refusal set are the `Object` statics' and Object integrity's.

Refused by name:

- `Reflect.set` with a Receiver other than its target (run-time abort): the realm's OrdinarySet looks for the own
  property on the object it walks, not on the Receiver, so OrdinarySetWithOwnDescriptor's Receiver steps would be
  wrong.
- `Reflect.setPrototypeOf` (still not native): the realm has no [[SetPrototypeOf]] over its heterogeneous carriers,
  and the IR's chain assumptions (`createsFromPrototype`, the realm-catalog gates) would need to see it. Next slice.
- `Reflect.defineProperty` where [[DefineOwnProperty]] could answer `false` (unchanged from #7979): needs a
  non-throwing define in the descriptor pack. Next slice.

Acceptance:

- Correctness: `tests/issue-8005-prepared-reflect-members.test.ts` agrees with node on get (accessor with Receiver,
  Symbol keys, a key's `toString`), set (data, accessor, read-only, the Boolean), deleteProperty (configurable or not)
  and ownKeys (order, Symbols, non-enumerable); a Receiver other than the target in `set` aborts by name.
- No ES5 pass is lost (1,200-file sample `/home/user/lanes/s5.txt`), no pass lost in the regression set.
- Code quality: one member-access entry for the three `dyn.member_*` forms and Reflect; one own-key list table; no
  new runtime body; no function or file over its budget.

## Result

Census `scripts/ir-census/prepared-census.mts --harness real --jobs 2`, 2026-12-15. Base = main c1a6f781 (clean
worktree), branch = this change. "Lost" = passes on base, not on the branch.

| Set | Files | Base | Branch | Lost |
| --- | --- | --- | --- | --- |
| every ES2015 file under `built-ins/Reflect/` | 153 | 92 | 119 | 0 |
| regression set: every ES2015 file under `built-ins/Object/{setPrototypeOf,defineProperty,getOwnPropertyNames}` (27), every other ES2015 file naming `Reflect.get/set/deleteProperty/ownKeys` (55), 118 evenly spaced ES2015 files under `built-ins/Object/` and `language/expressions/{delete,object}/` | 200 | 50 | 50 | 0 |
| ES5 sample `/home/user/lanes/s5.txt` (base: `/home/user/lanes/s5.jsonl`, main 68cde243) | 1,200 | 959 | 978 | 0 |

The ES5 row's base is the lane's census of main 68cde243, not c1a6f781: its 19 gains are main's own movement, not
attributed to this change; the row shows that no pass is lost.

What remains in the Reflect directory (34 files): 10 `Proxy` (`unknown class`), 9 `setPrototypeOf` (8 its own files, one
`preventExtensions` file), 7 `Reflect.set` with a Receiver other than its target (the named abort), 2 `arguments` past
its length, and single causes (the `defineProperty` refusal, `has` of a Symbol key, the large-index `ownKeys` literal,
the global object's descriptor, a `Function` literal). The 55 files of the regression set that name a Reflect member
outside the Reflect directory all stop earlier, mostly at `Proxy`.

Next slice: `Reflect.setPrototypeOf` (a realm [[SetPrototypeOf]] over the carriers, and the chain assumptions that must
see it), OrdinarySet with a Receiver other than the target (`buildSourceObjectSetDefinition` finds the own property on
the Receiver), and a non-throwing define for `Reflect.defineProperty`.

Tests: `tests/issue-8005-prepared-reflect-members.test.ts` (4 cases, node agreement and the named abort);
`tests/issue-3518-native-realm-requirements.test.ts` lists the native Reflect rows; `tests/issue-7979-prepared-reflect.test.ts`
now names `setPrototypeOf` as the non-native call. Re-run green: issue-7979, issue-3518, issue-7471, issue-7574
(own property names), issue-7710 (keys), issue-7579 (computed prototype omissions), issue-7934, issue-7343.

Not done here: the fresh-context adversarial review (CLAUDE.md, IR quality rule) is left to the lead before release.
