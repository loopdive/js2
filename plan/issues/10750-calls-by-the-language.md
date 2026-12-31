---
id: 10750
title: "Structs: what a call by the language can change, and references that are never null"
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [8869, 9698, 10720]
---

# #10750 — Calls by the language, and references that are never null

## Problem

Two places where the structs of #9698 know less than the program shows:

- An object with a method that the language calls by itself (`toString`, `exec`, an iterator) counts as one that unknown
  code uses: each of its setters gets a value of any type, and what its getters give counts as handed out. Acorn's
  `Parser` has an iterator and eleven getters. The language uses only the names that it knows, such as `done` or
  `lastIndex`.
- A dynamic value that becomes a reference which is never null is cast to the type **with** null. Every read behind it
  asks for null once more.

## Implementation Plan

- `outside.ts`: `touchByLanguage` beside `touch`, with the same bookkeeping (`#giveTo`). It runs only the accessors under
  the names in `READ_BY_BUILT_INS`, which `mayRead` asks as well (`isReadByBuiltIns`). An accessor whose name is not known
  can have any of these names, so it still runs. An object that is handed out in another way still counts as used.
- `objects.ts`: `accessors` takes the names that the caller asks for.
- `sealed-values.ts`: `intoContent` casts to the class itself where the storage is never null.
- Three things stay as they were for every caller: `JSON.stringify` reads all of what a `toJSON` answers with, an element
  getter runs where the language can find it, and an object whose method is unknown code counts as used by any code.
- Code quality: one predicate for the names of the language instead of the same condition twice.

## Result

Acorn (230 KB of source, Node 25, fastest of several processes, builds in turns, against main 599077588c, 2026-12-31),
without training: linear memory about 3 % faster, WasmGC about 2.5 %. Each of the two parts alone brings about 2 %, which
is near the noise.

Tests: `tests/issue-10750-never-null-references.test.ts`, and a case in `tests/issue-8869-object-flow.test.ts` with a setter
under a name that the language does not know, one that it does, and one whose name is computed.

`tests/issue-10750-calls-by-the-language.test.ts` holds what the review with fresh context found: getters in what a `toJSON`
answers with (one row fails on main, too, where no name in the program is `toString`), and unknown code that the language
runs as `Symbol.hasInstance`, `toString` or an iterator, and that runs a setter.

Not changed, and the same on main: an unknown function that a **prototype** holds as `toString` may write plain fields of
the object it is called on. The analysis does not see that; it needs an issue of its own.
