---
id: 8559
title: "IR path: OrdinarySet with a Receiver other than the object"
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
depends_on: [8541]
related: [8005, 8039, 8166, 8541, 8574]
---

# IR path: OrdinarySet with a Receiver other than the object

## Problem

`p.x = 1` on a proxy without a `set` trap stops at run time ("a Proxy's [[Set]] without a set trap"), and so does
`Reflect.set(target, key, value, receiver)` ("Reflect.set with a receiver other than its target"). Both are §10.1.9.2
OrdinarySetWithOwnDescriptor with a Receiver that is not the object: the property found on the object's chain decides,
and the Receiver, which may be a proxy, stores the value by its own [[GetOwnProperty]] and [[DefineOwnProperty]]. The
realm's `js.object.set` looks for the own property on the Receiver first, so it answers only the ordinary case.

ES2016 `reverse/length-exceeding-integer-limit-with-proxy` needs it (and #8574).

## Implementation Plan

- **`src/ir/program/dynamic-ordinary-set.ts` (new)**: `ordinarySet`, the body of the shared `set` operation (#8541) for
  an object that is no proxy. The Receiver is the object: the realm's `js.object.set`, as before. Else the
  specification's steps: the own property, the parent's [[Set]] (the shared operation again, so a proxy on the chain
  works), the setter, or the store on the Receiver. An ordinary Receiver stores by `js.object.set` below an object that
  holds nothing, which is [[DefineOwnProperty]] with a Boolean answer; a proxy by its two internal methods.
- **A write may name its Receiver** (`AccessMode`), as a read does. `Reflect.set` and a proxy that forwards pass it, so
  the checks for members the realm left out run as for any write.
- **`src/ir/program/dynamic-descriptor-objects.ts` (new)** takes the readers of descriptor objects out of
  `dynamic-proxy.ts`, which `ordinarySet` and `ordinaryDefine` need too.
- **A descriptor's field is the descriptor object's own property** (`descriptorField`): a `writable` or `set` on
  Object.prototype is none.
- **`ordinaryDefine`** answers for an array: a key other than `length` while `length` is writable. A write through
  `new Proxy([], {})` ends there.

Not in this issue: a TypedArray with another Receiver, or as another
object's Receiver (§10.4.5; named aborts), an ordinary object whose prototype is
a proxy, and a define that may answer `false`.

### Acceptance criteria

- Correctness: answers, stored attributes, setter calls and trap order agree with node in
  `tests/prepared-ordinary-set-receiver.test.ts`; no test262 file that passes on the base is lost.
- Quality: the steps are written once per program (the shared operation); no second reader of descriptor fields.

## Result (2026-12-22)

test262, Prepared path, standalone, 202 files: `Proxy/{set,defineProperty}`, `Reflect/{set,defineProperty}` and the
files of Array, Object and `language/` that name a proxy. 188 of them were also measured for #8541; against that
branch (head `9c22d200`) this one (`fdb0f41a`) gains 13: 7 of `Reflect/set`, 4 of `Proxy/set`, 2 of
`language/statements/with`. Two files that passed ran into the 10 s limit (`Proxy/defineProperty/trap-is-undefined`,
`return-boolean-and-define-target`); run alone, both pass on either branch in the same time (16 to 26 s).

ES2016 `reverse/length-exceeding-integer-limit-with-proxy` passes once #8574 is in as well.

Review (2026-12-22, head `bf99aeba`): the goal was not met. A field on Object.prototype counted as a descriptor's, which
let a write replace a getter; a TypedArray's element took no conversion where the call names the array as the Receiver.
Both are fixed and in the test. A copy of `dataObject`, a second test of the Receiver in `Reflect.set` and a second test
for the key `length` are gone.
Measured again on the fixed head `e7d05904`: 75 of the 202 files pass, 72 before the fixes, none lost.

Merged with main `c3b7e425f4` (2026-12-23): `Object.assign` (#8370) writes through the shared `set`, so a proxy as its
target agrees with node. A proxy as its source, or as an object spread's or rest's, was still the run-time abort
"call of a Proxy": the copy now reads its keys through `ownPropertyKeys`, which `Reflect.ownKeys` shares.
