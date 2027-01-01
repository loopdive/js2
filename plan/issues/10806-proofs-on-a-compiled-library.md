---
id: 10806
title: "A program on a compiled library keeps what is proven of its objects"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: compiler
language_feature: native-programs
goal: performance
parent: 9038
related: [8635, 9482, 9664, 10137, 10767]
layer-budget-allow-middle:
  count: 8
  reason: "2027-01-01: the console no longer gets structs where the program replaced a method that it calls; that abort was on main"
layer-budget-allow-built-ins:
  count: 8
  reason: "2027-01-01: a program is told whether its compiled library is proven, which nothing said before"
---

# #10806: A program on a compiled library keeps what is proven of its objects

## Problem

Development builds put a program that prints objects on a library that is compiled once (#9482, #10767). There, the compiler
took every built-in for changed by the library (`markRunsAfterUnseenCode`) and did not analyze the program's objects at
all (`wholeProgram`). So no class, literal or array had fixed fields, and each access went through the library's
`js_object_get`. Octane's deltablue ran 26 times and raytrace 55 times as long as with the proofs.

Compiled whole, the same program keeps the proofs beside the same libraries: #10137 stores which of their texts leave the
built-ins alone. A compiled library was not asked for that.

## Measurements before

2027-01-01, a cloud box with four cores, clang 18, Node 25.9, main c8fd64c1f8, `js2 --native -O0 --cache-dir`, the library
in the cache: see the table in the result.

## Implementation Plan

1. **The library says what is proven** (`compiler/library-image.ts`). `CompiledLibrary.leavesBuiltIns` is true where each
   library that the program names is proven (`isProven`, taken out of `markSuppliedSource`), and the one that shows its
   objects. The image also holds libraries that are not proven, which the program does not name (`structuredClone`, the
   writable streams). `LibraryImageContent.onlyAdds` says that neither their start nor a call under a composed name changes
   a built-in; a test runs the image's text and compares all built-ins. The image with `Intl` and `Temporal` adds methods to
   prototypes, Node's library is not proven, and the parts of a linked program see each other: all three stay as they were.
2. **The program is told** (`ir/realm-library/program-parts.ts`). `markOnCompiledLibrary` takes the library and marks unseen
   code only without the proof. `wholeProgram` then gives the program to the object flow, which knows that there is a
   library (`hasLibrary`), and the console is the library's (`libraryBringsConsole`, `hasLibrary` in `programAbsences`).
3. **What the analysis found wrong:**
   - The structs are types of the program, so they are reserved as its own (`program-sealed-classes.ts`).
   - The output of a library's console has to be readable where the program itself prints no text
     (`native-string-output-requirements.ts`).
   - A program that replaces a method that the console calls, such as `Array.prototype.push`, gets the console's own
     values there, and trapped. `isPrintCall` asks for these methods now, and for `Array.isArray`, `JSON.stringify` and the `next` of arrays. This was wrong on main for whole builds, too.
4. **Stored facts**: #10776 changed the texts of `TextEncoder` and `TextDecoder`, and nothing renewed their proofs
   (`build-library-facts.mts`), so each program with one of them lost its own.

Target structure: no new module. The proof of a library's text is asked in one place, `isProven`; `libraryBrings` loses its
two parameters, which one caller used with one value each.

Acceptance: each program prints what Node prints, on WasmGC and native; the programs above run as fast as the proofs allow;
a whole build stays byte for byte as it was.

## Result

2027-01-01, same box, main ebb6fe0c19 against the branch merged with it, one sequential run of each, library in the cache:

| program | build, main (s) | build, branch (s) | run, main (ms) | run, branch (ms) |
| --- | --- | --- | --- | --- |
| deltablue | 15.3 | 12.5 | 17.9 | 0.67 |
| raytrace | 17.1 | 13.1 | 103 | 1.74 |
| richards | 12.7 | 8.8 | 10.3 | 0.26 |

- 102 programs out of the repo's tests and 84 generated ones (classes, literals, arrays, accessors, computed keys, proxies)
  print on the host image what Node prints.
- Whole builds of 14 programs, each for WasmGC and linear memory: 12 programs are byte for byte as on main. The two others
  replace `Array.prototype.push` and `String.prototype.slice`; they trapped on main while they printed.
- Failing here as on main, for reasons of their own: two cases of `issue-9263-compiled-console` (the size of a program) and
  one of `issue-10012-wasi-commands-on-node-library` (a new warning).

Not done:

- The array iterator whose `next` a program replaced, and `Object.prototype.toString`, still run in the library's console.
- The library's console still calls the program's `String.prototype.slice` where the program replaced it, in whole builds
  too; Node's does not.
- Nothing fails where a text of a library changes and its stored proof does not. It happened twice within a week (#10776,
  and the streams on main ebb6fe0c19), and now costs the development builds of each program with that library its speed.

The review with fresh context found that a program could replace `Array.isArray` or `JSON.stringify` and trap in the console;
both are test cases now. It also found that what is told of files alone did not count a compiled library.
