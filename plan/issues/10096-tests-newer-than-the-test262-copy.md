---
id: 10096
title: "Pass the tests that are newer than js2's copy of test262, and move the copy"
status: done
sprint: current
created: 2026-12-27
completed: 2026-12-27
priority: high
goal: conformance
# 2026-12-27: the generated library had 1,589 lines before this change and has as many after it.
loc-budget-allow:
  - src/stdlib/generated/intl-library.ts
---

# #10096 — tests that are newer than js2's copy of test262

js2 measured itself against test262 of July (`b363f29d3c`). The current one (`3bdf15a6e2`, December) has 566 new files,
245 with a changed text, and eight changed harness files.

## Measurement

2026-12-27, main `04ad1b555`, the queue's runner on the IR path, WasmGC, the 811 files: 770 passed, 41 failed. The
command line refuses 36 more, class elements with an escaped keyword as a name.

| Files | Cause |
|---|---|
| 36 (command line) | TypeScript's parser refuses or misreads a class element whose name is a contextual keyword with an escape |
| 8 | `\A`, `\z`, `\Z` in a RegExp (proposal, stage 4 tests) |
| 2 | A Locale's collations are not those of Collator, its numbering systems are always `latn` |
| 5 | A script whose direction CLDR does not know is `ltr` |
| 6 | `byteLength` and `byteOffset` of a DataView out of bounds: 0 now, a TypeError before |
| 4 | `lastIndex` inside a surrogate pair, flag `u` or `v` |
| 4 | Typed-array keys of more than 15 digits stop the program |
| 4 | The flags `i` and `v`: V8, which js2 asks for the members of a set, does not fold a property before the operators |
| 2 | `Promise.try` answers a promise of its class unwrapped |
| 2 | The object flow does not know `chunks` and `windows` of an iterator |
| 2 | `continue` to a label that stands before another label |
| 1 | `sort` reads and writes an array-like of length 1 |
| 1 | `{ function arguments() {} }` assigns the function to the `arguments` of its function |

## Implementation Plan

- **Escaped names:** `src/checker/misread-syntax.ts`, one table of leading keywords in place of the case for `let`.
- **RegExp boundaries:** `src/shared/contracts/regexp-host-pattern.ts` writes the pattern that the host can check. Both
  compilers get an end of input beside the end of a line, no new opcode.
- **Sets under `v`:** one evaluator (`evaluateClassSet`) for every class and set escape. It folds each operand before the
  operators work, from the case table that the run-time compiler has. The older lowering of `\q{…}` in `parse.ts`
  (110 lines) goes.
- **Surrogate pairs:** the start of the match moves in `regexp-test-body.ts`; `pairAt` is the one test for a pair.
- **Keys:** `realm-typed-array-keys.ts` compares 16 and 17 digits with ToString(ToNumber(key)).
- **Locale:** tables from the CLDR and from the data that Collator has, generated.
- **Object flow:** `engine-properties.ts` gets every member that js2 has beside Node 25's: found by asking a compiled
  program for the own names of its built-ins.
- **`arguments`:** `argumentsUsePlan` counts the block function as a write of the binding; the exception for the name in
  `annexBApplies` goes.
- **test262:** the copy moves to `3bdf15a6e2`. The two rules that changed (DataView, `arguments`) contradict tests of the
  July copy, so code and copy move in one pull request.

Acceptance: the 811 files pass on WasmGC, linear memory and native; no test of an edition that both copies have is lost;
no test is named in the compiler.

## Result

2026-12-27, this branch, the queue's runner on WasmGC, linear memory and native: all 811
files pass on each. Of the 299 files that the runtimes page listed as failing in staging, among the new files and in
proposals, 207 pass; 64 of the others need ShadowRealm.

A fresh review found three wrong answers, now fixed (`arguments` read by a parameter's expression, numbering systems of a
tag whose region implies another script, the time that `\p{RGI_Emoji}` takes under `iv`) and duplicates, now one helper
each (`completionRecord`, `unlabelled`). A crash of the compiler that the list of the runtimes page showed is fixed too: a
function in the block of a `with` beside another function.

A test of this change showed an older mistake: `structuredClone` copied a buffer with `slice`, which runs the program's
`constructor` and could call itself without end. It copies the bytes now.

What stays:

- A function whose parameters read `arguments` and whose body has `{ function arguments() {} }` keeps the arguments
  object in its body, where the function should take its place: js2 has one binding for both.
- In an arrow function with such a block, `arguments` is `undefined` before the block runs, as in V8. The specification
  has the outer function's object there.
- ShadowRealm and re-exports of a source-phase import, both proposals.
