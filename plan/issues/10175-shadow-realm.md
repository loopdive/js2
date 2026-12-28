---
id: 10175
title: "The proposal ShadowRealm: evaluate, importValue and wrapped functions"
status: done
sprint: current
created: 2026-12-27
completed: 2026-12-27
priority: medium
goal: conformance
related: [1356, 9197, 8781, 9218, 9753]
---

# #10175 — ShadowRealm

## Problem

64 files of test262 use the proposal's `ShadowRealm`. None passes: the compiler has no such global. A run of all proposals
(`TEST262_INCLUDE_PROPOSALS=1`) counts them as failures.

## Implementation Plan

The compiler already copies the realm for `$262.createRealm()` (#8781), compiles the texts that a Script gives other realms
as one function at its end (#9218), and runs a library in each realm (#9753). `ShadowRealm` is one more such library:

- `src/stdlib/shadow-realm/index.ts`: the class, WrappedFunctionCreate, CopyNameAndLength, GetWrappedValue and
  ShadowRealmImportValue. Each realm runs it, so an error and a wrapped function belong to the realm whose code makes them.
- `realm-texts.ts`: the texts of `evaluate`, whose wrapped results may be called with more texts, and the modules of
  `importValue`.
- `realm-module-code.ts`: a module as a strict function whose answer has its exports.
- `realm-code-text.ts` asks for the modules' files. `src/test262/realm-texts-in-files.ts`, taken out of the entry file, finds
  them beside the program's.
- A program whose entry is a module keeps the function in a file of its own, a Script that runs before the modules.
  `program-parts.ts` treats it as a part of its own, as a library is.
- `realm-entry.ts`: the count of realms includes `new ShadowRealm()`.
- Acceptance: all 64 files pass on WasmGC, linear memory and native. A program that names
  neither `ShadowRealm` nor `$262.createRealm` keeps its bytes, but for one that lists every property of the global object
  with `Object.getOwnPropertyDescriptors(globalThis)`: it stopped before and now holds every built-in.

## Limits

Each of these stops the program or refuses it; none gives another answer.

- A text or a module that the compiler has not seen, as for the other realms (#9218).
- A module with an import, a default export or a top-level `await`, and one imported under a second name.
- A direct `eval` in a text or a module that would see the function around the code, or whose text no literal shows.
- More realms than the compiler counts: objects of a class that extends `ShadowRealm`, or `new ShadowRealm()` in a text of a
  program of modules.
- A program of modules that makes a `ShadowRealm` and stores a built-in that the library reads on the global object.

In a program of modules, a realm that `$262.createRealm()` makes has no `ShadowRealm` of its own.

## Result

2026-12-27: a review with fresh context found eight wrong answers, all in code that test262 does not have: a statement
without its semicolon ran into the next one, an `import/**/()` lost its module, a failed wrapping threw another realm's
TypeError, a setter of `Array.prototype` saw the arguments. All are fixed, with tests.
