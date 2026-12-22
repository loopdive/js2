---
id: 8584
title: "Keys of physical resources come from their content; the closure root has a type of its own"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [8374, 8373, 3518]
assignee: "ttraenkler/session-i"
---

# Keys of physical resources come from their content

Step 1 of the production plan in #8374. A program is to be linked to a library that was compiled before. Both compiles have
to give one name (key) to the same type, function or global. Today they do not.

Measured on main 1fe6d49b9, 2026-12-22, Prepared standalone path. Four small programs, each under two file names, eight
compiles: of 684 keys only 2 are the same in all.

| Cause | Example |
|---|---|
| The key contains the name of the source file | `native-realm:"ir-source:v1:…:entry:one.js":lookup` |
| The key contains a counter | `…:wrapper:signature:1`, `…:capture:shape:0`, `…:metadata:realm:metadata:2` |

With the file name removed by a script, 192 of 351 keys are the same in ten compiles of five programs. The others are string
literals, units of the program itself, resources only one program needs, and the counters. The counters are the harmful part:
`wrapper:signature:0` is in every program and means another signature in each.

The root of all closure types has the same fault. It is the wrapper of the first signature a program happens to use, so its
meaning depends on the order of the source.

## Implementation Plan

One rule: **a key says what the resource is, not where it came from.** A ledger belongs to one program, so the file name
distinguishes nothing in it.

1. **No source in a key.** The issuers of the prefixes drop it: `native-source-closure-requirements.ts`,
   `native-object-access-requirements.ts`, `native-realm-requirements.ts`, `program-native-async-resources.ts`,
   `native-string-values.ts`, `native-number-format.ts`, `native-promises.ts`, `native-values.ts`, `native-vectors.ts`,
   `native-string-number.ts`. Fields and parameters that only served the key (`anchor`) go with it. Keys of the program's own
   units and bindings keep their identity: they are the program's.
2. **Closure wrappers by signature** (`resources/native-closures.ts`). The key is the lowered parameter and result types.
   It includes the brand (`boolean`, `symbol`, `bigint`), because a result is boxed by it and Wasm has one type for all of
   them. The walk still finds an equal signature without the brand and refuses a program that holds two brands of one
   signature: a call through a value cannot tell them apart.
3. **Built-in metadata by the built-in** (same file): the request's `key`, which already is the identity in the cache there.
4. **Capture structs by wrapper and lowered captures** (`resources/native-source-closures.ts`). Two logical shapes that lower
   to the same fields are one type and are reserved once.
5. **Cells of mutable captures by their field, brand included** (`resources/native-ref-cells.ts`).
6. **Constant arrays of regular expressions by their words** (`resources/native-regexp-literals.ts`). They had a counter, so
   the first pattern of every program had the same key. Equal arrays share one slot.
7. **The root is a type of its own**, reserved before the first wrapper: the same three fields, no parent, key `closure-root`.
   Every wrapper is its child, the first one too.

Names of types keep their counter: they are for reading a dump and are not compared.

Not in this issue: a check that equal keys have equal content (digest). It has a user only when there is an image, step 5 of
#8374.

**Acceptance**

- A test compiles programs under different file names and with their functions in different order. Every key that two of them
  share describes the same type, signature or global, wrappers with their lifted signature and brand included; the same
  signature, built-in or capture struct has one key in all of them. The programs of the test share one fact about the whole
  program: whether the ordinary object has subtypes (generators, promises, buffers, `RegExp` objects). With another answer
  `native-realm:objects:object` is an open type instead of a final one. #8374 settles such facts by lowering the consumer
  with the image's facts, and its digest compares the type.
- The bodies of functions change only by indices, and where equal capture structs or equal regular-expression arrays are now
  one. Modules do not grow, compile time does not change measurably.
- The ordinary pipeline is byte-identical.
- Quality: no new module, no second cache. Fields without a reader are removed.

## Result

Measured 2026-12-22, branch against main 6e0105ee7, Prepared standalone path.

| | Before | After |
|---|---|---|
| Keys that are the same in all compiles (5 programs, 2 file names each) | 2 of 700 | 190 of 375 |
| 251 test262 files (language, Array, Object, Function, Promise, String, Map; every 83rd) | 169 pass | the same 169, every other verdict the same |
| Size of the 169 modules | 23.6 MB | 22.1 MB (-6 %) |
| Compile time of the 169 | 288 s | 290 s |
| 13 example programs on the ordinary path | | byte-identical |
| 63 test files that use these modules | 40 tests fail | 29 of these 40 fail, no other |

The keys that still differ are string and regular-expression literals, the program's own units and bindings, and resources only some programs need.
Function bodies of four programs (closures, `assert.js`, two regular expressions, `propertyHelper.js`; 83 to 612 functions)
were compared without names and indices: in each program all but two are equal, and those two differ only in constants that
are a type's index, one higher because of the root type.

The size falls because the file name was part of the name of every helper function in the name section.

35 async test262 files were compared too, but the Prepared path refuses all of them before and after, so they show nothing.

Two tests built a second population of closures or vectors on one ledger. The ledger now refuses that by the key, so the tests
expect the refusal; a copied vector carrier covers the check they no longer reach.

A capture struct that two closure shapes share is new: two functions that each hold a function value had a struct each.

Eleven tests in the changed files failed on main already and are repaired:

- Six expected the ledger to notice an altered resource at the next query. Since #7354 (Perf4) it does so when a phase closes.
  They now expect the refusal there, as nine other test files already do.
- One found a gap: a failure that an accessor causes and swallows while a phase closes was overwritten by "sealed". The phase
  now stays failed (`#closePhase` in `module-reservations.ts`).
- Four expected the async frames to be the first gap of a list; main lists another gap before it.

A review by an agent with fresh context found the counters in the keys of regular expressions and the missing brand in the
key of a cell. Both are fixed, and the test covers them. It also found that `native-realm:objects:object` is final or open
depending on the program; the acceptance criterion now says so.

A second review found no fault in the code. It asked for the comparison of function bodies, the test of the copied vector
carrier, and small clean-ups; all are done.
