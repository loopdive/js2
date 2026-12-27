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
- Acceptance: all 64 files pass on WasmGC, linear memory and native. A program that does not name `ShadowRealm` keeps its
  bytes.

## Limits

A text or a module that the compiler has not seen stops the program, as it does for the other realms (#9218). So do a
module with an import, a default export or a top-level `await`, and a module imported under a second name.
