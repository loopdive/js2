---
id: 8166
title: "Prepared IR path: a proxy's [[DefineOwnProperty]] (defineProperty trap) for Object.defineProperty and Reflect.defineProperty (§10.5.6)"
status: done
assignee: ttraenkler/claude-ir-proxy-define-own-keys
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8158, 8039, 8171, 8172]
loc-budget-allow:
  # 2026-12-19 (#8166): the `js.object.descriptor-fields` row of the source objects' table (+12 over main
  # ab39d8638): a row lives in this table, its body in src/runtime/wasmgc/values/object-static-bodies.ts.
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8166 — a proxy's defineProperty trap on the Prepared path

## Problem

#8158 answered [[GetPrototypeOf]], [[IsExtensible]], [[PreventExtensions]] and [[GetOwnProperty]] of a proxy.
`Object.defineProperty` and `Reflect.defineProperty` of a proxy are still the named run-time abort `call of a Proxy`,
as are `Object.keys`, `Object.getOwnPropertyNames` and `Reflect.ownKeys` ([[OwnPropertyKeys]], the ownKeys trap).

## Implementation Plan

Measured before coding (main ab39d8638, `/home/user/wt-base`, census `--harness real --jobs 1`, 2026-12-19): the
283-file subset of #8158 (every ES2015 `built-ins/Proxy/` file but the `*-realm.js` variants, plus the 10
`built-ins/Reflect/` files that build a proxy) passes 124. Not passing at `call of a Proxy`: `Proxy/defineProperty`
15 of 16 not-passing files (one is `Proxy.revocable`), `Reflect/defineProperty/return-abrupt-from-result.js`, and
`Proxy/ownKeys` 22 (two more stop at `Object.getOwnPropertySymbols` / `Proxy.revocable`).

This slice is defineProperty; ownKeys is the next one (below).

§10.5.6 needs Desc, the Property Descriptor record of ToPropertyDescriptor(attributes), three times: the trap gets
FromPropertyDescriptor(Desc), a new object with only the fields Desc has; the checks of a `true` answer read Desc; and
without a trap the target's [[DefineOwnProperty]] gets Desc. The trap can change the object it gets, so the checks
cannot read it back.

Target structure:

- One realm row, `js.object.descriptor-fields(object, attributes)`: FromPropertyDescriptor(ToPropertyDescriptor(
  attributes)) onto `object`, only the fields present. Its body (`object-static-bodies.ts`,
  `buildDescriptorFieldsDefinition`) reuses the realm's one ToPropertyDescriptor helper and the CreateDataProperty of
  own-descriptor (`dataField`, now shared); the record's fields (`fromDescriptorRecord`, `descriptor-record-bodies.ts`)
  share the Boolean boxing with FromPropertyDescriptor of an own property (`booleanOfBit`). No descriptor logic in the
  IR.
- `src/ir/program/dynamic-proxy.ts`: `defineProperty`, a row of `OBJECT_TRAP_METHODS` in the shape of its four
  siblings. Desc is kept as a null-prototype object (`record`, the row over the attributes; no getter can observe a
  second conversion of it), the trap's object is the row over `record` onto a new ordinary object. Both are built
  before the trap's lookup, as Object.defineProperty and Reflect.defineProperty run ToPropertyDescriptor first: a new
  optional `before` of `InternalMethod`. The `true` answer's checks (`definedOnTarget`, steps 10-16) read the target's
  own property and IsExtensible after the trap; compatibility is #8158's `compatible` (the realm's
  ValidateAndApplyPropertyDescriptor on a probe), the two remaining checks reuse `unless`/`flag`, and #8158's local
  `unlessAbsent` and `writableField` become the shared `unlessAbsent` and `whereSetFalse`. Without a trap the walk ends
  at the target's own [[DefineOwnProperty]]: `definePropertyOrThrow` (Object.defineProperty's, now shared with the
  static) or `ordinaryDefine` (Reflect's, moved out of its Steps), by the operands' `failure`.
- Both defines live in `dynamic-object-statics.ts`, side by side and of one shape (`object, key, attributes, then,
  operand`), so the proxy module does not depend on Reflect's. ToPropertyDescriptor's TypeError for attributes that
  are no object is one helper, `describedBy`, used by Reflect.defineProperty and the trap's conversion.
- `dynamic-object-statics.ts`: `proxyStatic` answers Object.defineProperty (a `false` answer the TypeError, through
  `orThrow`, which preventExtensions now shares); the static's String-object and unheld-key guard is the module's
  `unlessUnheldKey`.
- `dynamic-reflect.ts`: Reflect.defineProperty dispatches a proxy target by `withProxies`.
- `src/shared/contracts/proxy.ts`: `defineProperty` joins `OBJECT_TRAPS`.

Acceptance:

- Correctness: `tests/issue-8166-ir-proxy-define-property.test.ts` agrees with node on the trap's arguments,
  the descriptor object (its keys in FromPropertyDescriptor's order, its prototype, a trap that changes it), the read
  order (ToPropertyDescriptor before the trap's lookup), the answers of both statics, every invariant TypeError,
  forwarding through a proxy chain, and the named refusals. `tests/issue-8158-ir-proxy-remaining-traps.test.ts` and
  `tests/issue-8039-prepared-proxy.test.ts` still pass.
- No ES5 pass lost on the 1,200-file guard; the 805 Prepared proving programs compile to the same bytes.
- Code quality: one new row in the shape of its siblings; no descriptor validation in the IR; no duplicated arm (the
  helpers the slice needs are #8158's, lifted); no function over budget.

## Result

Census `--harness real --jobs 1`, 2026-12-19. Base is main ab39d8638 (`/home/user/wt-base`), branch is this change.

| set | files | base pass | branch pass | pass → not-pass |
| --- | ---: | ---: | ---: | ---: |
| `built-ins/Proxy/defineProperty` | 16 | 0 | 13 | 0 |
| `built-ins/Reflect/*` (the 10 that build a proxy) | 10 | 7 | 8 | 0 |
| rest of `built-ins/Proxy/` (non-realm) | 257 | 117 | 117 | 0 |
| **subset total** | **283** | **124** | **138** | **0** |

The three `Proxy/defineProperty` files left: `null-handler.js` (`Proxy.revocable`), `trap-is-missing-target-is-proxy.js`
(a String object target's index key, the realm's abort), `trap-is-null-target-is-proxy.js` (Reflect.defineProperty
on a non-extensible target, below).

ES5 guard: the 1,200-file ES5 sample on the final code against its census on main 8fabe15 (`/home/user/lanes/w13/s5-base.jsonl`, 991 pass): 1,000 pass, 0 pass → not-pass, 9 won (Function constructor, annexB and harness files: none names Proxy or defineProperty of a proxy, so attributed to main between 8fabe15 and ab39d8638, not measured). Byte identity: `scripts/prepared-byte-identity.mts` on base and branch, 805 of 805 proving
programs identical (748 compile, the rest refuse alike).

Code size (`.tmp/rv/size.mts`, binary bytes, base → branch): `var p = new Proxy({}, {}); var o = {};` 25,948 →
25,948; plus one `Object.defineProperty(o, "a", { value: 1 })` 28,262 → 31,116, three 28,712 → 32,767 (+825 per
further site, base +225); one `Reflect.defineProperty` 43,330 → 44,820, three 45,951 → 49,430 (+2,305 per further
site, base +1,310); after the review fixes one `Reflect.defineProperty` 44,821, three 49,441 (+2,310). Without a
proxy: Object.defineProperty 26,139 → 26,139, Reflect.defineProperty 39,090 → 39,090 (the first commit of this
branch made it 39,089: Reflect's `true` was boxed after the define's branch instead of inside it; with
`ordinaryDefine`'s `then` it is inside again, as on main). The growth is #8158's follow-up (every site of a trapped
internal method inlines the trap machinery), filed as
[#8171](8171-ir-proxy-trap-program-helpers.md).

Refused by name (run-time abort), unchanged or new:

- Reflect.defineProperty that forwards to a target whose [[DefineOwnProperty]] could answer `false` (not extensible,
  an array, a non-configurable own property): `Reflect.defineProperty where [[DefineOwnProperty]] may answer false`,
  as for an ordinary target;
- a defineProperty trap's `true` answer on a target that is itself a proxy: `a Proxy whose target is a Proxy` (the
  invariant check would recurse); a `false` answer is answered;
- attributes that are a proxy (ToPropertyDescriptor would read it as an ordinary object): Object.defineProperty
  on a target that is no proxy `ToPropertyDescriptor of a Proxy` (new: on main it read the proxy as an ordinary
  object, a silent wrong answer), elsewhere the kind chain's `call of a Proxy`; a proxy as a descriptor inside an
  Object.defineProperties / Object.create map is still read wrongly, filed as
  [#8172](8172-ir-proxy-descriptors-in-properties-maps.md);
- the ownKeys trap and everything #8158 lists besides defineProperty.

Next slice: ownKeys (22 + Reflect.ownKeys): CreateListFromArrayLike over the trap's answer with the String/Symbol type
check, the duplicates TypeError and the key-set invariants against the target's non-configurable keys and a
non-extensible target, best as one realm row over the checked list; then Object.keys through [[GetOwnProperty]] of
each key (the getOwnPropertyDescriptor trap) and Object.getOwnPropertyNames.

Tests: `tests/issue-8166-ir-proxy-define-property.test.ts`, 4 cases, all pass.

Adversarial review (fresh context, READY with minor findings), resolved: `ordinaryDefine` moved from
`dynamic-reflect.ts` next to `definePropertyOrThrow`, both of one signature; the duplicated ToPropertyDescriptor
TypeError arm is `describedBy`; proxy attributes on an ordinary target abort by name; the code-size follow-up is
#8171; the slug drops "own-keys" (ownKeys is the next slice). Kept: `InternalMethod.before`. ToPropertyDescriptor
must run before the handler's GetMethod (§20.1.2.4 step 3, §28.1.3 step 3: its getters are observable), and the
trap's own argument, FromPropertyDescriptor(Desc), must be built before the call; with callers converting first,
both statics would also build that argument (a §10.5.6 step 8 detail) or the method would need another hook for it.
`before` keeps all of §10.5.6 in its row.
