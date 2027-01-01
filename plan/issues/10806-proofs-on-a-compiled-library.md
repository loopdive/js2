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
  count: 9
  reason: "2027-01-01: the console no longer gets structs where the program replaced a method that it calls; that abort was on main"
layer-budget-allow-built-ins:
  count: 6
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
     values there, and trapped. `isPrintCall` asks for these methods now. This was wrong on main for whole builds, too.
4. **Stored facts**: #10776 changed the texts of `TextEncoder` and `TextDecoder`, and nothing renewed their proofs
   (`build-library-facts.mts`), so each program with one of them lost its own.

Target structure: no new module. The proof of a library's text is asked in one place, `isProven`; `libraryBrings` loses its
two parameters, which one caller used with one value each.

Acceptance: each program prints what Node prints, on WasmGC and native; the programs above run as fast as the proofs allow;
a whole build stays byte for byte as it was.
