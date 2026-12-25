---
id: 9492
title: "RegExp: the flag i of a pattern built at run time covers letters outside ASCII"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: bug
area: runtime
language_feature: regexp
goal: npm-library-support
sprint: current
related: [6677, 6678, 9081]
---

# #9492 — RegExp `i` at run time, for letters outside ASCII

## Problem

Acorn compiled with js2 stops with `unreachable` when it reads moment 2.30.1's `moment.js` (found by the thread that
measures native programs). Acorn builds a RegExp from each RegExp literal it reads, and moment.js has one with the flag
`i` and characters such as `\u00A0-\u05FF`. The compiler that builds RegExps at run time refused every pattern in which
`i` meets a character outside ASCII: `new RegExp("ä", "i")` threw a TypeError at its first use, or stopped the program.
A RegExp that is a literal of the program itself was never affected.

## Implementation Plan

- **One table of case pairs, in runs.** `scripts/gen-case-tables.mjs` writes `CASE_PAIR_RUNS` (206 runs of
  `[start, count, stride, distance]`) and `UNICODE_CASE_PAIR_RUNS` (33 more) next to the tables of `toUpperCase` in
  `src/shared/contracts/standalone-case-tables.ts`. Without `u` two characters are equal by their uppercase forms, with
  `u` by simple case folding. The second takes all pairs of the first and some more, so one table answers both.
- **At compile time** `src/regexp-compiler/casefold.ts` reads that table. It asked the engine that runs the compiler
  about each of 65,536 characters before.
- **At run time** a new module `regexp-pattern-compiler/case-images.ts` adds to a set of characters every character that
  is equal to one of its own. ASCII sets without `u` take a short way that never builds the table.
- **One way for literals.** The parser turns a literal character that has equals outside ASCII into a set (`literal` in
  `core.ts`). The special cases for K, S and the refusals in `emitChar`, `foldRange` and `unsafeForFold` go away.
- **What stays refused:** `\p{…}` under `i`, and a backreference under `i` in a pattern with a character outside ASCII,
  because the matcher compares a backreference by ASCII letters alone. A wrong answer would be worse than the refusal.

### Acceptance criteria

- Every pair of the engine's case tables gives Node's answer, without and with `u`, on WasmGC and linear memory.
- Acorn on linear memory reads moment.js.
- A program without a RegExp built at run time does not change by a byte; building a RegExp takes no longer.
- Code quality: one table and one function for the equal characters at run time, no special case per letter.

## Result (2026-12-25, against main `131bea67a`)

- Acorn on linear memory reads moment.js and gets Node's tree size; all 66 RegExp literals of the file can be built.
- `tests/issue-9492-case-at-run-time.test.ts`: all cased characters up to U+FFFF with `i` and up to U+1FFFF with `iu`,
  each searched in the text of all of them, plus sets, `v` sets, modifiers and lookbehind, on both backends.
- 2,400 random patterns (sets, groups, modifiers, lookaround, flags `u`, `v`, `s`, `m`), 1,200 per backend, give Node's
  match and groups; about half of them find something.
- `casefold.ts` gives the same sets as before for all 65,536 characters and 1,500 random sets.
- Size of a small program that builds RegExps at run time, after `wasm-opt -O3`: WasmGC 109,790 to 111,971 bytes, linear
  memory 170,936 to 178,990 bytes. Linear memory writes the table one number at a time; a copy from the data segment
  would be smaller for every constant array and is a separate piece of work. Programs without one: same bytes.
- Building and using a RegExp (x64, Node 25.9, half of them with `i`): WasmGC 0.62 and 0.64 µs, linear memory 1.17 and
  1.15 µs, which is within the noise.
- Six tests expected the refusal of `/é/i` as their example of an unsupported pattern. They use a backreference now.

## Left

- `/(.)\1/i` finds no `äÄ`, also as a literal: the matcher compares a backreference by ASCII letters. That was so before.
- `\p{…}` under `i`, and a backreference under `iu`, are still refused at run time.
