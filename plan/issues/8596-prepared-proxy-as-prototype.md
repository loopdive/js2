---
id: 8596
title: "IR path: an object created with a proxy as its prototype"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-g
depends_on: [8064, 8559]
related: [8039, 8211, 8398, 8541, 8574]
---

# IR path: an object created with a proxy as its prototype

## Problem

`Object.create(new Proxy(…))` stops at run time ("call of a Proxy"). 20 test262 files outside Temporal use a proxy as
a prototype; measured for #8541 (2026-12-22), 18 of them fail for `Array`, `Proxy`, and among these is ES2016
`Proxy/has/trap-is-null-target-is-proxy`.

The realm's ordinary object links another ordinary object by a typed field, and about ten realm bodies walk that link.
A proxy in it would need every one of them to stop there, and a missed one would answer wrong.

## Implementation Plan

An object whose prototype is a proxy is a value of the proxy kind. The realm's carrier `$Proxy` gets a third slot, the
**link**: such an object holds its own properties in `[[ProxyTarget]]` (an ordinary object without a prototype), a
handler without traps, and its prototype in the link. A real proxy's link is null.

- An IR site that does not answer the proxy kind aborts by name, and no realm body reaches the object through a link of
  its own. The realm bodies that ask "is this an object?" took a proxy for none; #8064, a predecessor, has them abort.
- Without traps, the walk of `dynamic-proxy.ts` forwards to the own properties: right as it stands for
  [[GetOwnProperty]], [[DefineOwnProperty]], [[Delete]], [[OwnPropertyKeys]], [[IsExtensible]] and
  [[PreventExtensions]].
- [[Get]], [[HasProperty]], [[Set]] and [[GetPrototypeOf]] look at the link. Their methods get a `linked` step
  (`InternalMethod`), where the walk stops at an object with a link: the own property, else the same shared operation
  (#8541) on the link; for [[Set]] the steps of `dynamic-ordinary-set.ts` (#8559) with the link as the parent.
- `Object.create` makes one where its first argument is a proxy or such an object.

Not in this issue: `Object.setPrototypeOf`, `Reflect.setPrototypeOf` and `__proto__` with a proxy as the new prototype
(the object exists already; #8211 has them stop by name).

### Acceptance criteria

- Correctness: answers and trap order (with the receiver) agree with node in `tests/prepared-proxy-as-prototype.test.ts`;
  no test262 file that passes on the base is lost.
- Quality: no change to a realm body that walks a chain; no second implementation of OrdinarySet or of the walk; a
  program without proxies is byte-identical.

## Result (2026-12-22)

test262, Prepared path, standalone, the 322 files of `Proxy`, `Reflect`, `Object/create` and `Object/setPrototypeOf`
that name a proxy: 176 pass on #8541 and #8559 (heads `c4a9f293`, `fdb0f41a`), 185 with this (`1373eb27`), none lost. One
gain, `Proxy/revocable/length`, was a timeout on the base; the other 8 are of `Proxy/{get,has,set}`.

Again with main `6c3dbb61` and #8064 merged in, the same 322 files: 186 pass, none lost (the one more passes since the
merge). The five sites of the review abort for such an object too.

Of the 20 files with a proxy as a prototype, 8 pass. The rest: 4 set the prototype of an existing array to a proxy
(#8211), 3 of `Proxy/has` need #8574 or a member of RegExp.prototype the realm leaves out, 3 stop for a reason that is
not the prototype, and 2 run into the 10 s compile limit.

What such an object `C` does not do yet stops, as for any proxy:

- a write to an own property that is not configurable, or after `Object.preventExtensions(C)`
- `C` as a constructor's or generator function's `prototype`, `class extends`, `instanceof`
- `Object.prototype` methods on it, `Object(C)`, `Object.hasOwn`, `Object.keys`, `Object.getOwnPropertyNames`,
  `Reflect.ownKeys`, `Object.freeze`, `Object.defineProperties(C, …)`
- `C` as the list of `apply`, as a key of a Map, Set, WeakMap or WeakSet (#8578), and its conversion to a primitive
- a trapping proxy over `C`
- without a site name: `JSON.stringify`, `for`-`in`, `Promise.resolve`, and the bodies of #8064

Review (2026-12-22, head `1373eb27`): the goal was not met, as five realm sites took such an object for no object
(#8064 has them abort). Two allocation bodies became one, and the list above is complete for what the review tried.

Merged with main `4457040f2b` (2026-12-23): such an object is never callable, also where its prototype is a callable
proxy (#8602), and `Object.assign` (#8370) to and from it agrees with node; both are in the test. `setPrototypeOf`
(#8211) with the prototype the object has answers `true`, on an object that is not extensible `false`; a real change is
the named abort, as the link is immutable, and so is one that the specification refuses as a cycle. Private elements
(#8385) a class installs on it by a constructor that returns it are the object's own, apart from the proxy's, and reach
no trap. Where the prototype is revoked (#8254) the object is not: its own properties answer, and what goes on to the
prototype throws.
