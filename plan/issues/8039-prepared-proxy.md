---
id: 8039
title: "Prepared IR path: Proxy as a realm constructor and a carrier kind, with the get, set, has and deleteProperty traps (§10.5, §28.2)"
status: done
assignee: ttraenkler/claude-ir-proxy
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7979, 8005, 7933, 7934]
loc-budget-allow:
  # 2026-12-16 (#8039): the Proxy constructor's rows (`proxyRows`, in `collectionRows`' shape) sit beside the other
  # families' rows; the catalog's private row builders (`callable`, `members`, `methodProperties`) are not exported.
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-16 (#8039): +2 lines, the proxy rows' import and spread beside the collections' (one table of rows).
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8039 — Proxy on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) `Proxy` was neither a class nor in
scope. Census of main 68cde243 (`/home/user/lanes/s15.jsonl`, 1,200-file ES2015 sample): `unknown class "Proxy"` 88
files, `identifier "Proxy" is not in scope` 10. In the ES2015 list 451 files name Proxy: 310 under
`built-ins/Proxy/`, 141 elsewhere (mostly tests that observe the order of operations through a logging handler).

## Implementation Plan

Measured before coding (main a68dffe5, census `--harness real`): every one of the measurement sets' files that names
Proxy stops at the front end (`unknown class "Proxy"`), 0 pass.

Target structure, each piece beside its siblings:

- `src/shared/contracts/proxy.ts` (new, foundation): the constructor's catalog data (`PROXY_ID`, `PROXY_LENGTH`,
  `PROXY_STATICS`) and the trap table `PROXY_TRAPS` (the four answered traps and the internal method each stands
  for), as `reflect-methods.ts` is for Reflect.
- `src/runtime/contracts/native-realm-catalog.ts`: `proxyRows`, in `collectionRows`' shape: `%Proxy%` (length 2,
  constructible, no `prototype`, identity-only `length`, `name`, `revocable`) and `%Proxy.revocable%`, held with
  `%Proxy%`.
- `src/runtime/wasmgc/values/proxy-realm-bodies.ts` (new) and `src/backend/wasmgc/resources/native-realm-proxies.ts`
  (new): the carrier, a struct of its own (no ordinary object, so a realm operation that is not a proxy's own fails
  its ordinary-object cast instead of reading an empty object), and the rows `js.object.is-proxy`,
  `js.object.proxy-create`, `js.object.proxy-target`, `js.object.proxy-handler`, spread into the source objects'
  table as the collections' storage rows are.
- `src/ir/program/dynamic-value-kinds.ts`: the carrier kind `proxy`, a row in each kind table (`typeof` "object", the
  realm test `js.object.is-proxy`, an object, its member access arm `proxy`), admitted only where the program holds
  the Proxy family, so a program that does not name Proxy has the same kinds as before.
- `src/ir/program/dynamic-value-chains.ts`: the one gate. `kindChain` and `splitKinds` give the proxy kind to a site
  only where the site uses the named variant `answeringProxies` (the same two chains); everywhere else a proxy is the
  named run-time abort `<operation> of a Proxy`. So no existing arm reads a proxy as an ordinary object, without
  editing the 59 chain sites. `unreadAnswer` is the one unread answer of a result type (after a throw or an abort),
  which `abortAs`, the proxy module and the BigInt module share.
- `src/ir/program/dynamic-proxy.ts` (new, ir-program): the construction (§28.2.1.1) and one parameterised internal
  method (`internalMethod`: handler and target, GetMethod, Call, or forward to the target) that [[Get]], [[Set]],
  [[HasProperty]] and [[Delete]] instantiate, with the invariant checks of §10.5.7-10.5.10 written as two shared
  predicates over the target's own descriptor (`fixedProperty` for get/set, `reportedAbsent` for has/delete).
- Sites that answer a proxy: the member access (`memberAccess`'s `proxy` arm through `MemberAccessBuilders.proxies`,
  set by `proxiesOf` where the program holds the Proxy family, as `typedArrayWrite` is), HasProperty (`hasProperty`: the `in` operator and
  Reflect.has), Reflect's `get`, `set`, `has`, `deleteProperty` (the Reflect functions named as the trap of the
  internal method they run) and `typeof` (`typeofText`, moved out of `legalizeDynamicValues`, which is at its
  budget).
- `src/ir/realm-static-call.ts`: a Proxy's target and handler, and a member of a literal handler, are carriers
  whatever the lib types them (the flow rule's exemption the RegExp arguments have).

Not reused: the legacy standalone `$Proxy` / `$ProxyTraps` (`src/codegen/object-runtime-prototype.ts`). The IR has
its own carrier, because the legacy one is tied to the direct-AST runtime's object layout and trap dispatch.

Reuse: the forward of [[Get]] and [[Delete]] is the member access itself (`computedMemberAccess` on the target, with
the proxy as [[Get]]'s Receiver), HasProperty's forward is `hasProperty`; the trap call is `callbackCall`; ToPropertyKey
is `toPropertyKey`; the descriptor is the realm's `js.object.own-descriptor` behind `unlessUnheldOwnKey`.

Refused by name (run-time abort):

- every operation on a proxy but the five above (`Object.keys`, `Object.getOwnPropertyDescriptor`, ToPrimitive,
  `instanceof`, a for-in, …): `<operation> of a Proxy`;
- a callable target (`a Proxy of a callable target`: the proxy would be callable, [[Call]] / [[Construct]] are the
  next slice);
- a target or a handler that is itself a proxy (the internal method on a proxy target would recurse);
- [[Set]] without a `set` trap (OrdinarySet would define the property on the proxy as its Receiver, which needs the
  getOwnPropertyDescriptor and defineProperty traps);
- `Proxy.revocable`: a function object without an algorithm (the realm's named abort of a built-in it cannot call).

Acceptance:

- Correctness: `tests/issue-8039-prepared-proxy.test.ts` agrees with node on the four traps (arguments, `this`, the
  answers, the call order), on the forward without a trap (an accessor's Receiver is the proxy), on Proxy's
  TypeErrors and on the invariants; the refusals above abort by name.
- No ES5 pass is lost; a program that does not name Proxy compiles to the same binary.
- Code quality: one trap table; one internal-method skeleton for the four traps; one gate for every other
  operation; no MOP operation written twice; `legalizeDynamicValues` does not grow.

## Result

Census `--harness real --jobs 1 --timeout-s 400`, 2026-12-16. Base is main a68dffe5 (`/home/user/wt-base`); branch is
this change. The subset has 60 files evenly spaced from the 300-file ES2015 `built-ins/Proxy/` list and 30 evenly
spaced from the 141 ES2015 files elsewhere that name Proxy. The box ran at load 20-40 on 4 cores, so the subset is
smaller than the brief's 300 + 200. Three files whose census child was killed for lack of memory were re-run alone.

| set | files | base pass | branch pass | pass → not-pass |
| --- | ---: | ---: | ---: | ---: |
| `built-ins/Proxy/` (evenly spaced) | 60 | 0 | 12 | 0 |
| names Proxy elsewhere (evenly spaced) | 30 | 0 | 1 | 0 |
| ES5 guard: 60 files evenly spaced from the ES5 list, binary sha256 | 60 | 53 compiled | 53 identical | 0 |

On the ES5 guard, 7 of the 60 files are compile errors on both sides, and all 53 compiled binaries are byte-identical.
The full 1,200-file ES5 census was not run because of the box load.

What the 77 branch non-passes stop at (counts from the branch census):

- 25: `call of a Proxy`. A proxy is passed to an operation this slice does not answer, such as `Object.keys`,
  `Object.getOwnPropertyDescriptor` or `Object.isExtensible`.
- 20: `call through a value of a built-in the realm cannot call`. Most of these are `Proxy.revocable`.
- 9: the `$262.createRealm` / global object abort (`*-realm.js`). This is not about Proxy.
- 4: `a Proxy of a callable target`. 3: `a Proxy whose target is a Proxy`. 1: `a Proxy's [[Set]] without a set trap`.
  1: `dyn.instanceof of a Proxy`.
- 2: a wrong answer: `Function.prototype.call` with a proxy as `this` into a realm built-in
  (`Error/prototype/stack/setter-proxy-wrapping-prototype.js`), and a proxy stored in an object that `JSON.parse`'s
  reviver walks (`JSON/parse/reviver-object-delete-err.js`). See the known gap below. Neither file passed on base.
- 12: front-end limits that are not about Proxy (`with`, `eval`, `class … extends`, `.bind`, …).

Known gap, the next slice: the realm's own bodies test "is an object" as "an ordinary object or a closure"
(`objectTypeIdx` / `rootTypeIdx`, for example `isObject` in `json-reviver-bodies.ts`). A proxy can reach one of those
bodies without passing a gated IR site: through a function value call (`f.call(proxy)`), as a callback's result, or
stored in a property that a realm body later reads. That body then reads the proxy as a non-object. Fixing this
means one realm-side predicate for "is an object" that knows the proxy carrier, so the realm can answer it or abort
by name. It is a realm change across about 30 body sites, so it is filed as its own slice:
[#8064](8064-realm-is-object-knows-proxy.md).

Not answered yet (next slices, in measured order): ordinary operations on a proxy (`ownKeys`,
`getOwnPropertyDescriptor`, `defineProperty`, `getPrototypeOf`, `isExtensible`, `preventExtensions`), then
`Proxy.revocable` and revoke, `apply` / `construct` for a callable target, [[Set]] without a trap (OrdinarySet
through the proxy's `getOwnPropertyDescriptor` / `defineProperty`), and a target that is itself a proxy.

Also out of scope here: a computed `in` that misses on an ordinary object aborts with
`property presence can depend on unpopulated realm properties`, on main as well. The test file therefore checks the
forwarded `has` with a key that is present.

Tests: `tests/issue-8039-prepared-proxy.test.ts`. 4 cases: the four traps, the forward without a trap and the
TypeErrors, the invariants, and the named aborts. All four pass.
