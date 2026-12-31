---
id: 9722
title: "test262: the object that emulates undefined ([[IsHTMLDDA]]), and a function as the prototype of a literal or a class"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
es_edition: ES2027
goal: ir-full-coverage
sprint: current
related: [8781, 9007, 9401]
---

# #9722: The object that emulates `undefined`

## Problem

`$262.IsHTMLDDA` is an object of the test host with the [[IsHTMLDDA]] internal slot (§B.3.6, `document.all` of a web
page). A call of it answers `null`, `typeof` answers `"undefined"`, it is falsy, and `==` takes it for `undefined`. For
everything else (`===`, `??`, a default value, IsCallable) it is a function. js2's host had a plain empty function in its
place. Measured on main `830afd8b6`, 2026-12-26, in the test262 runner on the IR path: 18 of the 35 files that use it
fail.

| Files | Cause |
| --- | --- |
| 6 | a call of it must answer `null` |
| 1 | it must have no `prototype` of its own that can't be redefined |
| 10 | `typeof`, truth or `==` |
| 1 | a class whose parent's `prototype` is a function stops |

## Implementation Plan

One object of the host with the behaviour, and no special case for a test.

- **Host**: `scripts/test262-fyi-runtime.js` takes the object from a private entry, `__js2wasm_emulates_undefined(fn)`,
  where `typeof` says that the entry is a function, as `createRealm` does (#8781). A getter does it: a value there would
  double every test program (measured: 112 KB instead of 57 KB) and keep the selector of ordinary compiles from claiming
  the prelude. `realm/undefined-emulation-entry.ts`
  folds that `typeof` to "function" in a Script that names `IsHTMLDDA` only: every other test keeps its bytes free
  of it.
- **Runtime** (`native-dynamic-values.ts`): `js.value.emulate_undefined` keeps the object in a global,
  `js.value.emulates_undefined` tests a value for it by identity, and the one ToBoolean (`js.value.to_boolean`), which
  the built-ins use too, answers false for it. A program that does not use the first has no such arm; a compiled library has it.
- **IR** (`dynamic-undefined-emulation.ts`): `typeof` (`dynamic-typeof.ts`: as a text and compared) and the arm of `==` where a side is
  `undefined` or `null` ask for the object first.
- Two passes learn the kind of a value from tests: `typeof v === "undefined"` leaves no function, and a falsy value is
  no function. Neither holds here, so a program that makes the object goes without them.
- **A function or a proxy as the prototype of a fresh object** (`linkFresh`): the stand-in of #9401 can hold a function
  as well, so the prototype object of a class and an object literal (`{ __proto__: f }`) link one.
- An anonymous function after `__proto__:` in a literal has no name (§13.2.5.5): `functionInstanceName`.

Code quality: the entry sits beside the other private entries, the object's rules in one module, and heritage and literal
share one link.

## Result

Measured 2026-12-26 on main `2daf7ee29` plus this change:

- All 35 files pass, and `language/expressions/object/__proto__-fn-name.js`.
- 170 related files (`subclass`, `__proto__`, `Object.create`, `Object.setPrototypeOf`) pass as before.
- `tests/issue-9722-undefined-emulation.test.ts` compares programs with node's own such object (`%GetUndetectable()`).
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.

A test program that does not read the object has the same size as on main (56,518 bytes).

A program has one such object: the host gives every realm the same. A name that the source computes
(`$262["Is" + "HTMLDDA"]`) gives the plain function.

`typeof o === "object"` was false for an object with a link that is its own holder (since #9401, `Object.setPrototypeOf(o,
proxy)`): below its proxies a value of the proxy kind now counts as an object (`kindTest`). The row of
`tests/issue-8462-prototype-in-object-literal.test.ts` that expected an abort for `{ __proto__: function }` compares with
Node instead.

## Review

A review with fresh context found one wrong answer, `typeof` of a proxy of the object (fixed, with a test), and reads by
another name than `$262.IsHTMLDDA` (now seen). `typeof` got a module of its own, which also shortens
`legalizeDynamicValues`. Not changed: `linkFresh` and `ordinarySetPrototype` both choose between the two links, but the
second must also refuse cycles; the scan of the IR for the object is one walk beside the pass it guards; and a function
and a `__proto__:` value of one name count as the same, as they do for `Object.create`, which costs size only.
