---
id: 8759
title: "test262 runner: a worker compiles Temporal files on top of the precompiled library"
status: done
completed: 2026-12-24
created: 2026-12-23
updated: 2026-12-24
priority: high
horizon: m
feasibility: medium
task_type: infrastructure
area: test262
language_feature: temporal
goal: ir-full-coverage
sprint: current
related: [3451, 5353, 6723, 7551, 8373, 8374, 8635, 8710, 8718]
---

# The test262 runner uses the precompiled Temporal library

## Problem

A test262 file that names Temporal compiles the whole library from its text, twice (sloppy and strict). The runner stops a compile
after 30 s, and a file with `temporalHelpers.js` took up to 30 s in the sample below.

## Implementation Plan

| Question | Answer |
|---|---|
| Who builds it | `scripts/prewarm-test262-realm-library.mjs`, before the workers start: 31 s, 39 s of CPU. A worker never builds |
| Who uses it | a run with `TEST262_REALM_LIBRARY=compiled`. Every other run compiles the text as before |
| Where it lies | `.test262-cache/realm-library/bundle-<compiler hash>/<name>-<text hash>.wasm`, 6.6 MB |
| When a worker loads it | at the first file that names a key of the library (`demandedLibraries`), once per process |
| The file is missing or damaged | the test fails with that reason. The worker never changes to the text by itself, the pre-warm step builds a damaged file again |
| No compiler bundle | refused: without its hash a library of an older compiler would be found |

- `RealmLibrarySupply` (`src/compiler/realm-library-supply.ts`) alone reads a supply's `kind`: `source` joins the program's graph,
  `compiled` is what the program is emitted on (#8635).
- `compileRealmLibrary` (`src/test262/compile-realm-library.ts`) compiles the library for a program with the runner's options, and gives its
  functions the source text of built-ins. It was a test helper.
- The reader of a thrown error's kind (`exceptionKindExport`, which the runner sets) is the program's own on a library. Before, every
  file was refused with `image lacks inspection:flat`.

## Result, measured 2026-12-24

Every 64th file of `built-ins/Temporal` and `intl402/Temporal`, through the real worker on the IR path, two workers, Node 25. 72 files ran.
All pass in both forms. Compile time per file (both variants) in seconds, median / longest:

| Files | From the text | On the library |
|---|---|---|
| 43 without `temporalHelpers.js` | 9.2 / 11.1 | 6.3 / 8.6 |
| 29 with it | 25.7 / 30.0 | 17.9 / 23.9 |
| Sum of all 72 | 1,156 | 814 |

Before the reviews' corrections the sum on the library was 712: a program now asks the realm for what the library may have changed.

## Limits

- The interpreter runs every RegExp literal of a library and of a program on it. The search they share calls the function
  of a literal (#8988) by a number that only one text could give out. Main refused each such program since #8988.
- A literal `eval` is refused by name on the library, which may have replaced it. No Temporal file spells `eval`.
- The worker needs the source checkout's compiler bundle. The packaged one has no `decodeLibrary`.
- From the text, a top-level statement that reads a library's global with a name TypeScript does not know is refused by name, on
  main too. `Temporal` is known.
- A program on the compiled library gets no other library. One that also names a timer (#8917) is refused by name, and
  `console.log({})` stops it, as before #7172. No Temporal file and no harness file it includes names a timer.

## Not in this change

- **CI does not use it yet.** The daily run needs one job that builds the library, and the shards that download it. If the job fails,
  the measurement must not run. The merge queue needs nothing: no test up to ES2015 names Temporal.
- **What is left of the time** on the library is mostly the runtime: a program reserves and fills all its functions again and
  compares them with the library's (#8374, step 5).

## Which last steps a stored library takes

PR 8664 stores the library as it is emitted. A compile goes on from there, and some steps change bodies and types. Each step ran
on the library alone and on the library with a program on top. Then all 2,942 functions and 1,386 types of the library were
compared. Four programs: two lines, a binary tree, a loop of property reads, `assert.js` and `sta.js` with a small test. 2026-12-23, 07:49Z, without
`exceptionKindExport`.

| Step, in order | Changes in the library | Looks at the whole module | On the library alone |
|---|---|---|---|
| `stampAllocationOwners` | bodies and types | yes | only with its option: refuse it on a library |
| `widenNonDefaultableTypes`: non-null references become nullable | 188 functions, 646 types | no, each type by itself | same result. **Has to run before the bodies become bytes**, else Node rejects `__realm_regexp_construct` |
| `internalGcCarriers`: `externref` becomes `anyref` | 2,015 functions, 1,288 types | only for yes or no: imports, tables, exports with references, types that become equal | same result if the answer is yes |
| `liftInvocationContext`: call context as parameters | none | yes, the call graph | gives up on `__call_fn_method_0`, which also clears two globals for `new.target` (#8782) |
| `fusePropertyReads` to `specializeCursorGuards`, `passReceiverArguments` (8 steps) | none, or 11 functions | partly: most frequent keys, object layout | gives up on `js.object.get`, which begins with a TypedArray check (#8782) |
| `outlineFailureArms` | none | yes, equal arms of all functions | same result |
| `specializeNumberRegions` | 203 functions, one helper added | no | same result |
| `shareLocals` (#8757) | not measured here | no, its test pins that | before storing, as the last step |
| `emitBinary` | writes numbers for functions, types and globals | only those numbers | 2,813 of 2,942 bodies are the same bytes. The other 129 call the added helper, whose number follows the program's functions |
| wasm-opt, only with `-O` | bodies and types | yes | not for a library |

**So a finished library can be stored.** What has to hold:

1. The steps run on the library, in this order, before its bodies become bytes. The helper of `specializeNumberRegions` is then a
   function of the library, and all 2,942 bodies can be copied.
2. The types are stored **as emitted**, because a program compares its own with them. The linker runs the two type changes over the
   whole list. Each type is changed by itself.
3. The answer to `internalGcCarriers` is fixed when the library is built. A program that would answer no is refused with a name. The
   comparison of types needs the signatures of all functions whose reference is taken, so the library states its own.
4. The library decides the property steps, not the program. The 11 functions come from a program (two lines) that has no property read
   with a base check: there a shorter variant of the step ran.
5. The program's own functions go through the per-function steps as today.
