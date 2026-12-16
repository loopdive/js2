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
import-cycles-allow:
  - backend->ir: 122 # 2026-12-15 (#8005 review finding 2): native-realm-arrays reads each own-key list's key kind from the manifest's one OWN_KEY_LISTS table instead of restating it in the backend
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
  implicit in the instruction kind as one union, its `mode`: a read with its Receiver, a write with its value and what
  its failure is (`ignore` for sloppy PutValue, `throw` for strict, `answer` for Reflect.set's Boolean), or a delete
  with its strictness. `computedMemberAccess` is the one entry that the three `dyn.member_*` legalizations and Reflect
  share. The dead `label` field goes.
- `src/ir/program/dynamic-reflect.ts`: `get`, `set`, `deleteProperty`, `ownKeys` as `Steps` beside the others. The
  optional trailing argument (Reflect.construct's newTarget, Reflect.get's Receiver, Reflect.set's Receiver) is one
  helper, `withOptional`, which construct now uses too.
- `ObjectStaticBuilders.memberAccess`: the member-access builders reach the algorithms as `functionOperations` does.
- Reflect.ownKeys: a third own-key list contract `js.object.own-keys` (every own key, Symbols included) beside
  `own-names` and `own-enumerable-names`: one manifest table `OWN_KEY_LISTS` (`src/ir/runtime/contracts/manifest.ts`)
  names, per contract, the built-in that calls it and what it lists; the backend adds only which held receivers each
  must refuse (`OWN_KEY_LIST_PARTIALS`: `partialOwnKeys`, Object integrity's complete set), and
  `buildOwnKeyListDefinition` (was `buildOwnPropertyNamesDefinition`) takes the key filter instead of `enumerableOnly`.
  The IR's guard around a list (`ownKeyList`, `own-property-guards.ts`) is the `Object` statics' and Reflect's one
  helper.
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

Re-measured after the review fixes, merged with main 61933021 (2026-12-15): `built-ins/Reflect/` 119 / 153 (the
same 119 files as before the fixes, 0 lost against c1a6f781's 92); ES5 sample 978 / 1,200, 0 pass → not-pass against
`/home/user/lanes/s5.jsonl`.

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

Tests: `tests/issue-8005-prepared-reflect-members.test.ts` (5 cases, node agreement and the named abort);
`tests/issue-3518-native-realm-requirements.test.ts` lists the native Reflect rows; `tests/issue-7979-prepared-reflect.test.ts`
now names `setPrototypeOf` as the non-native call. Re-run green: issue-7979, issue-3518, issue-7471, issue-7574
(own property names), issue-7710 (keys), issue-7579 (computed prototype omissions), issue-7934, issue-7343.

Known difference, left as is: `Reflect.ownKeys` of a sloppy function lists 3 keys (`length`, `name`, `prototype`),
where V8 adds its own `arguments` and `caller` (implementation-defined: ES2015+ puts no own `arguments`/`caller` on a
sloppy function, §17 forbids only adding them to strict ones), while `Reflect.get(f, "arguments")` on the same function
is the named run-time abort ("a function's own arguments object"): the list does not show the property whose read
the realm refuses.

## Adversarial review

Fresh-context review (diff and plan, asked to prove the quality goal was not met), 2026-12-15. Correctness verdict:
met (~60 node-agreement probes; gc output byte-identical). Quality findings and their resolution, in a follow-up
commit:

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | should-fix: the access mode was split between `MemberSite` (`receiver?`, `write?`) and a separate `strictDelete?: boolean` parameter of `computedMemberAccess`; a site could carry a receiver and a write together. | Fixed: `MemberSite.mode` is one union `{kind:"read", receiver?} \| {kind:"write", value, failure} \| {kind:"delete", strict}`; `strictDelete` is gone; `SiteOf<kind>` replaces `WriteSite`; `answersBoolean`, the operation name and every read/write/delete test derive from `mode`; `ordinaryMemberDelete` reads `strict` from its delete site. |
| 2 | should-fix: own-key list contracts declared in four places (`OWN_KEY_LIST_STATICS`, `OWN_KEYS_CONTRACT`, `OwnKeyListContract`, `OWN_KEY_LIST_CONTRACTS`) plus the backend `OWN_KEY_LISTS` holding the backend-independent key kind; Reflect.ownKeys repeated the `getOwnPropertyNames` arm. | Fixed: one manifest table `OWN_KEY_LISTS` keyed by contract (owner, method, key kind); `OwnKeyListContract`, `OWN_KEY_LIST_CONTRACTS` and `ownKeyListOf(owner, method)` derive from it; the backend keeps only `OWN_KEY_LIST_PARTIALS`. One IR helper `ownKeyList` (`own-property-guards.ts`) serves `Object.getOwnPropertyNames`, `Object.keys` and `Reflect.ownKeys`. The backend's value import of the table is one more backend→ir edge, granted in the frontmatter (`import-cycles-allow`). |
| 3 | nit: `Reflect[m](o, k, v)` counted as a member use, not an escape (a computed name could be `set`); `typeof Reflect` counted as an escape. | Fixed: only a member with a literal name keeps `Reflect` from escaping; `typeof Reflect` is exempt through `isTypeofOperand`, which the `JSON` rule now shares. Probe `.tmp/rv/z.test.ts`: `var m = "set"; Reflect[m](Array.prototype, "bar", 2); [].bar` agrees with node. |
| 4 | nit: `Reflect["set"](o, "k", v)` / `Reflect["deleteProperty"]` not recorded as writes of `k` (`writtenName` read only a dotted callee); `REFLECT_KEYED_WRITERS` vs a hardcoded `"set"`; a repeated membership check. | Fixed: `writtenName` accepts either spelling of the Reflect writers; `REFLECT_KEYED_WRITERS` maps each to what it does (`installs` / `removes`) and `reflectKeyedWrite` answers that in one lookup, so the unspelled-install rule asks for `installs` instead of naming `"set"`. Probe: `Reflect["set"](Array.prototype, "foo", 1)` and `Reflect["deleteProperty"](Object.prototype, "zz")` agree with node. |
| 5 | nit: `MemberSite` exported without an outside user. | Fixed: no longer exported (Reflect's steps build the site structurally). |
| 6 | nit: `buildOwnPropertyNamesDefinition` / `nativeRealmOwnPropertyNamesDefinition` and their error message name the old single list. | Fixed: `buildOwnKeyListDefinition`, `nativeRealmOwnKeyListDefinition`, "an own-key list requires the realm's arrays". |
| 7a | nit: `putValue` allocated `ok` on the `answer` path. | Fixed: allocated only where a failure is ignored or thrown. |
| 7b | nit: `kinds.learn(result, …)` hoisted in Reflect.construct is redundant with `reflectConstruct`'s own. | Rebutted: `reflectConstruct` learns the kinds of its own result, which on the passed-newTarget path is one arm of `withOptional`'s branch, not the branch's result; the hoisted call is what types that result. On the direct path it learns the same set again (idempotent), which is simpler than restoring the per-path split. |
| 7c | nit: broken sentence in `NativeBuiltinFunctionRequirements.completeOwnKeys`. | Fixed: "for Object integrity (`freeze`, `seal`, `isFrozen`, `isSealed`) and (#8005) for Reflect.ownKeys". |
| 8 | nit tests: strict-mode Reflect.set / deleteProperty answering `false` without throwing, Reflect.set with a setter-only accessor on the prototype, a primitive Receiver for Reflect.get. | Added as the fifth case of `tests/issue-8005-prepared-reflect-members.test.ts` (also a getter-only inherited accessor, and sloppy vs strict getters with a primitive Receiver). |
| 9 | note: Reflect.ownKeys of a sloppy function gives 3 keys while `Reflect.get(f, "arguments")` aborts. | Noted above ("Known difference"). |
