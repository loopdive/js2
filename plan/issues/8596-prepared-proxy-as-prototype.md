---
id: 8596
title: "IR path: an object created with a proxy as its prototype"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-g
depends_on: [8559]
related: [8039, 8211, 8541, 8559, 8574]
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

- Every site already tests for the proxy kind, and one that does not answer it aborts by name. No realm body reaches
  the object through a link of its own.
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
