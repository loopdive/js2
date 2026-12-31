---
id: 9773
title: "Texts put together at run time for another realm's eval and Function"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: test262-conformance
related: [9218, 9264, 9306, 9730, 9762]
---

# #9773: Texts put together at run time for another realm's `eval` and `Function`

## Problem

A program that makes realms has the code it gives another realm as text in one function (`realm-code-text.ts`, #9218).
Its texts were those the source spells as constant arguments. Five files of `staging/` give others (census with the real
harness, 2026-12-26): `TypedArray/Tconstructor-fromTypedArray-byteLength.js`, `extensions/dataview.js`,
`TypedArray/constructor-ArrayBuffer-species-wrap.js`, `ArrayBuffer/slice-species.js`, `syntax/yield-as-identifier.js`.

- `` g.eval(`new ${ctor.name}([1, 2])`) `` for each constructor of a list, and texts with `JSON.stringify(list)`.
- `g.eval("var mod = …")` where the Script itself has a `let mod`.
- `g.Function("'use strict'; var yield = 3;")`, which throws the other realm's SyntaxError.
- `$262.createRealm()` in a loop: the module held one copy of the realm for the call.

## Implementation Plan

- `realm-texts.ts` adds the texts that the trial run of `eval/trial/` (#9264) sees reach another realm's built-in. The
  run is the one that ordinary `eval` uses; it learns the host's entry for a realm, the names of the constructors, a
  list as JSON, and that `globalThis.name` is the outermost scope's name. A text is a guess: the function compares the
  argument with it, and stops for any other.
- `realm-code-text.ts`: a `var` that meets a lexical name of the Script has an arm, which stops in the program's own
  realm. A text that certainly is no program has an arm that throws. Which realm runs and which SyntaxError is thrown
  ask private entries (`private-entries.ts`), since a program can replace `Function` and `SyntaxError`.
- `realm-intrinsics.ts` takes the reads of the realm's built-ins and their errors out of `function-object-lowering.ts`.
- `realm-entry.ts`: the count of realms multiplies a call by the length of the written lists that `for`-`of` loops around
  it walk, up to 16.

Acceptance: the five files pass; no other test262 file compiles to another program; the new code sits in the existing
modules, without a second trial run or a second table of texts.

## Result

All five files pass in the census (real harness, 2026-12-26). Of the 21,153 test262 files whose source names `eval`,
`Function` or `createRealm`, the trial run answers the same for every one, and the function of the texts and the count
of realms differ only for the five (compared with the parent commit).

Tests: `tests/issue-9773-composed-realm-texts.test.ts`, held to Node in two contexts.

## Review

An agent with fresh context found five programs that got a wrong value where the parent stopped: the first version asked
`instanceof Function` for the realm and threw `new SyntaxError`, both of which a program can replace. Private entries
answer both now, and two tests hold it. Also fixed: a loop that skips its call held up to 63 copies of the realm (now
16), the limit in characters of the texts, the kinds of a `constructor`, the length of `evalArm`, stale comments.
Left as it is: `sloppyScriptOrError` parses a text twice, once for each of the two questions.
