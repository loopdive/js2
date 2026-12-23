---
id: 8718
title: "The names a script puts on the global object are data, not code of the kernel"
status: ready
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

Written on 2026-12-23 from reading the code on main e947ba8356 with the branch of issue 8710. No yield is measured beyond the 16 files.

**One table.** A mutable global of the kernel, `native-realm:script-keys`, holds a vector of the declared names, in creation order. It is null
where the program is not one Script, or declares a name of the realm's globals. The bodies walk the vector; no name is in
them.

1. **`globalEnumeration` whenever the realm holds the global object**, no longer only where a for-in or an unstored key is read. Then a key
   that is not declared, not hidden and not stored is an own miss. That already covers every created name, so
   **`createdProperties` and `createdKeyMiss` go away** in the kernel. Check first: a program where the table is null and a name is
   created still needs its proof.
2. **The seed walks the table.** `realmFamilySeed` defines each stored name in a loop instead of a define per name. Names that are declared and
   not stored need a mark in the table, one flag per entry.
3. **Who fills it:** the program's start function, before the library's start and before the realm is initialized. The fill is in
   `program-startup-adapter.ts`, the strings are resources of the program. A library fills nothing: its own names are not on the
   program's global object (step 3 of issue 8374).
4. **Every program uses the table**, with or without a library. So there is one mechanism, and module bytes change for programs that hold
   the global object. The proof is by verdicts, not bytes.

| Module | Change |
|---|---|
| `src/runtime/wasmgc/values/builtin-function-property-bodies.ts` | `unstoredGlobalKey` walks the vector; `createdKeyMiss` is deleted |
| `src/runtime/wasmgc/values/own-key-walk-bodies.ts` | `globalLevel` walks the vector |
| `src/runtime/wasmgc/values/realm-family-bodies.ts` | The loop of the seed |
| `src/backend/wasmgc/resources/native-builtin-function*.ts` | Reserve the global; the lists leave the requests with their validation |
| `src/ir/program/native-realm-requirements.ts` | One field instead of three |

The compiler's direct access to a script variable stays as it is. Reused: the vector and its loop (`argumentVectorEach`), as the for-in
has it.

**Risk.** A computed access to the global object compares with every declared name in a loop instead of in line. With
`propertyHelper.js`, `assert.js` and `sta.js` that is about 34 names (top-level `var` and `function` lines, counted). Measure before and after on such a loop; if it is slower, the
answer is a map, not names in the code.

### Acceptance

- The 16 files reach the seal on a library with no differing body.
- No regression in ES5 and ES2015, and none in the time of computed access to the global object.
- `var`, function, `delete`, for-in and `Object.getOwnPropertyDescriptor(this, …)` each have a test on a library and without.
- One mechanism for these names, not two. `scriptProperties` and `createdProperties` are gone from the kernel.
- Before anything of issue 8373 (session lead, 2026-12-23): without it no file with `propertyHelper.js` can use the library.
