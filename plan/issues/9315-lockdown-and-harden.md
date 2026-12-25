---
id: 9315
title: "lockdown and harden: freeze the built-ins when the program says so, and any object with all it leads to"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: object-integrity
goal: npm-library-support
depends_on: [9262]
loc-budget-allow:
  # 2026-12-25: the project compile tells its resolver to leave the package ses to the IR path.
  - src/index.ts
  # 2026-12-25: one line, the arguments of a compiler call; what the calls are stands in src/ir/realm.
  - src/ir/from-ast.ts
---

# #9315: `lockdown` and `harden`

`freezeBuiltIns` (#9262) freezes the built-ins before the program starts, so a program with a polyfill cannot use it,
and it leaves the program's own objects alone. Endo's npm package `ses` has the two functions for that, `lockdown()` and
`harden(value)`. The package itself needs a compiler at run time (`Function`, `with`), so js2 has its own.

## What it does

`import "ses"` on the IR path, on both memory models. User documentation, with every difference from the package:
[docs/hardened-javascript.md](../../docs/hardened-javascript.md).

Not part of it: `Compartment` and ShadowRealm.

## Implementation Plan

Written with measurements of `ses` 2.4.1 in Node 22 on 2026-12-25.

- **A realm library in JavaScript** (`src/stdlib/lockdown`), like the timers and the console. The language can say
  nearly everything here, and one text serves both backends.
- **Calls by a reserved name** for what it cannot say: list the built-ins the realm holds, the keys and the prototype
  that one stores, freeze all of them, and set or clear a mark on an object. `src/ir/realm/compiler-calls.ts` is the one table
  of such calls; `run-realm-jobs.ts` goes into it.
- **The operations** stand beside the one of #9262 in `frozen-built-ins-body.ts` and share its walk. Freezing gets a
  flag that leaves the global object as it is.
- **The import** gets a module of types in the place of the package (`src/ir-option/ses-package.ts`). Only then is the
  library offered to the compile, and only a program that names a function of it takes it.

Quality criteria: no second list of the realm's objects, no second walk, one lowering for all compiler calls, no change
of the output of a program without the import.

### Decisions

- **A mark on the object, not a set of hardened objects.** js2's `WeakSet` keeps its members alive. Hardening 200,000
  objects of two took 1,275 ms and 211 MB with a set, on linear memory 985 MB, and a million ran out of memory there.
- **The mark is set when `harden` reaches an object** and taken from all of them when it throws. So no object is frozen
  twice, and none keeps a mark that is not true. A proxy takes no mark: its handler is asked again.
- **A `harden` inside a proxy's trap does its whole work itself**, without the marks of the outer one, which may still
  fail. If it only went on with the outer one's list, a trap that catches the failure would hide it from the outer one.
- **The library calls no method after its start**, and no iterator, since the program may have replaced them. The one
  exception, `console.error` for the list of what was removed, comes after everything is frozen.
- **What the program replaced stays**, frozen, as long as it is of the same kind; what it added goes. Another prototype,
  constructor or kind of property makes `lockdown` throw, as in the package. `lockdown` compares the prototype that each
  built-in stores (`js.object.built-in-link`), because `Object.getPrototypeOf` stops the program for `console`.
- **The reserved names mean something only in the compiler's own sources.** The refusal of the prefix in the program's
  text does not see `_\u005fjs2b_`.
- **`Object[Symbol.for("harden")]` is left out**: the compiler answers calls such as `Object.keys(o)` without reading
  `Object`, and refuses every write to it in such a program.

## Result

Measured on 2026-12-25 in a cloud container (4 cores, Node 22).

| Check                                                   | Result                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------ |
| 107 cases against `ses` 2.4.1 in Node                    | the same answers on `standalone` and `linear`                |
| Smallest program with `lockdown()`                      | 84 kB standalone, 976 kB linear, 8 to 9 s to compile         |
| 200,000 times `harden` of two new objects, standalone   | 800 ms, 61 MB                                                    |
| The same on linear memory                               | 1,110 ms, 475 MB: that backend frees nothing during a call                                                    |
| The same with `ses` in Node                             | 270 to 360 ms                                                |
| Programs without the import                             | 805 programs byte for byte the same; `--freeze-built-ins` alone changes by its new flag                                                     |

The cases are `tests/fixtures/issue-9315`. They run in Node with the package too, which is how the expected answers
were made.

Open: with a typed array in the program, the check of the built-ins in `lockdown` can bring some 800 kB more into the
module (154 kB to 968 kB for one test program). Without `Uint8Array` the same program has 128 kB. Which part of the
runtime that is has not been looked at.

An independent review tried to break it and found six ways in which something stayed changeable without an error: a
changed prototype of a built-in, a global such as `Map` that the program replaced, an addition that cannot be deleted, a failure that a proxy's trap catches, a reserved
name written with an escape, and a `console.error` of the program. Each is fixed and has a test.

Found on the way and not part of this: a program that uses `console` as a value takes 10 s to compile, with and without
this change.
