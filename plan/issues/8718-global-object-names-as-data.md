---
id: 8718
title: "The names a script puts on the global object are data, not code of the kernel"
status: in-progress
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
feasibility: hard
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8635, 8710]
---

# The global object's names as data

## Problem

A script's `var x` and its functions are properties of the global object. The compiler writes these names into the bodies of the
realm's kernel: `findOwn`, `deleteOwn`, `lookup` and the for-in functions compare a key with each name in turn. So these bodies
differ from program to program, and a program on a compiled library (issue 8710) is refused with
`image holds another body of …`.

Measured on 2026-12-23 on the branch of issue 8710: 16 of 110 test262 files, 3 bodies in most of them, 11 or 12 in a file with
`propertyHelper.js`. Nearly every Temporal test about a property's descriptor includes that file.

**What the kernel knows today** (`calculate` in `src/ir/program/native-realm-requirements.ts`)

| List | From the program | Used in |
|---|---|---|
| `scriptProperties` | `var` and function names stored on the object | `realmFamilySeed`: one define per name when the realm starts |
| `createdProperties` | names only a sloppy write creates | `createdKeyMiss`: one comparison per name |
| `globalEnumeration.declared` | all declared names | `unstoredGlobalKey`, `globalLevel` of the for-in, `partialShape` |
| `globalEnumeration.hidden` | none: the realm's own global names | the same three |

`hidden` is the same for every program that holds the whole runtime. Only the first three lists are a problem.

## Implementation Plan

Second version, 2026-12-23, after reading the kernel on the branch of issue 8635. The first version held the names in a vector that
each body walks. That has two faults: the kernel of a program without calls has no vector functions, and a lookup would compare
about 34 names one by one in a file with `propertyHelper.js`.

**One table, and it is an object.** The kernel holds `script-keys`, an ordinary object without a prototype. Each name is an own
property of it, so the existing `findOrdinary` answers a lookup by hash and the existing own-key list gives the order of creation.
The property's enumerable flag says which kind a name is:

| Flag | Name | What a miss in the global object's own storage means |
|---|---|---|
| enumerable | declared by the script (today `globalEnumeration.declared`) | the property is there and not stored: present for `in` and `hasOwn`, abort for a value |
| not enumerable | only a write creates it (today `createdProperties`) | an ordinary miss |

A second global, `enumerated-global`, is the global object if all its keys are known, else null. Today that is decided when the
kernel is built (`globalEnumeration` is there or not), but it depends on the program: a script that declares a name of the realm
(`var Array`) has no known enumeration.

**The program fills both, not the kernel.** One function of the program, owner `program`, called by the startup adapter after the
library's initialization and before the first unit: it runs the realm's initializer, defines the stored names (`scriptProperties`)
on the global object, fills the table and sets `enumerated-global`. The strings are the program's.

- A program whose only content is declarations has no startup unit today and needs the adapter for this call.
- A library fills nothing special and has no exception: its script names are filled by its own function. Which names a library
  may have on the global object is step 3 of issue 8374.

**What the kernel still knows** when it is built: whether it needs the table at all, and `hidden`, the realm's own global names, which
are the same for every program. A program that holds the whole runtime always has both. An ordinary program has them where it
has them today, so nobody pays for a list they do not read.

| Module | Change |
|---|---|
| `src/runtime/wasmgc/values/global-script-keys.ts` (new) | The table: allocation, the program's fill, and the lookup that `createdKeyMiss`, `unstoredGlobalKey` and the for-in share |
| `src/runtime/wasmgc/values/builtin-function-property-bodies.ts` | `enumeratedGlobal`, `unstoredGlobalKey` and `createdKeyMiss` leave; no name of a program is left |
| `src/runtime/wasmgc/values/own-key-walk-bodies.ts` | `globalLevel` lists the table's own keys |
| `src/runtime/wasmgc/values/realm-family-bodies.ts` | The define per script name leaves the seed |
| `src/backend/wasmgc/resources/native-builtin-function*.ts` | Reserve the two globals; the three lists and their validation leave the requests. `program/validation.ts` checks the lists already. |
| `src/ir/program/native-realm-requirements.ts` | `scriptKeys` (data of the program) and `globalShape` (what the kernel is built with) instead of three lists |
| `src/ir/prepared-program/program-startup-adapter.ts` | Calls the fill |

The compiler's direct access to a script variable stays as it is.

**Risk.** Module bytes change for programs that hold the global object, so the proof is by verdicts and by a comparison of results, not
by bytes. Programs that do not hold it keep their bytes.

### Acceptance

- The 16 files reach the seal on a library with no differing body.
- No regression in ES5 and ES2015, and none in the time of computed access to the global object.
- `var`, function, `delete`, for-in and `Object.getOwnPropertyDescriptor(this, …)` each have a test on a library and without.
- One mechanism for these names, not two. `scriptProperties` and `createdProperties` are gone from the kernel.
- Before anything of issue 8373 (session lead, 2026-12-23): without it no file with `propertyHelper.js` can use the library.
