---
id: 10137
title: "A program that uses a js2 library keeps the proof that nothing changes the built-ins"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [8369, 8624, 9067, 8373, 9891]
---

# #10137: A program that uses a js2 library keeps the proof that nothing changes the built-ins

## Problem

`prototypesArePristine` asks every source of a program whether it may change `String.prototype` or `Array.prototype`. A
realm library (`setTimeout`, `TextEncoder`) is such a source, and defines its globals with `globalThis.x = …` or
`Object.defineProperty(globalThis, …)`. The question takes that for a possible change of anything. So one mention of
`setTimeout` made each `text.charCodeAt(i)` of the whole program find its method by name, and compare it, per character.

## Implementation Plan

- **Proof:** the audit of #9067 (`src/ir/analysis/object-flow/audit.ts`) already tells what a file does to objects that
  it did not make. `scripts/lib/library-proof.mts` asks it about each library's text, with a program behind it that gets
  and replaces each global. The library must change only its own globals and members, run no text as code, call no
  function of another text, and give a program no built-in object that the program does not name, by a result, a global
  or an error (`Outside.gaveAway`).
- **Stored form:** `scripts/build-library-facts.mts` writes the digests of the proven texts to
  `src/stdlib/generated/library-facts.ts`. The compiler compares the digest of the source that it adds. A text that has
  changed since, or that gets the code of `freezeBuiltIns` behind it, has no fact. So a stale file costs speed and never
  a right answer.
- **Use:** `RealmLibrary.leavesBuiltIns` holds the fact, and `prototypesArePristine` leaves such a source out. Nothing else changes:
  the program's own files answer every question as before.
- **Reused:** the audit, `writeGenerated`, `program-parts.ts`. No second analysis.
- **Quality criterion:** one place that proves, one that stores, one that asks; no list of library names in the compiler.

## Result

Proven: timers, microtasks, performance, text decoder, text encoder.

Measured 2026-12-27 against main c6ae3daf1, both built from source, Node 25.9, 4 cores, milliseconds, two runs each:

| Program | main | with the fact |
| --- | --- | --- |
| 11 million `charCodeAt`, beside `setTimeout` | 633, 443 | 32, 43 |
| 11 million `charCodeAt`, beside `TextEncoder` | 694, 645 | 40, 32 |
| hash of 600,000 words, beside `setTimeout` | 116, 141 | 36, 35 |

Programs without a library do not change.

## Limits

- The parts of the web library (`URL`, `Headers`, `Blob` …) have no proof. They are joined to one text and pass classes to
  each other (`defineClass`, `defineGlobal`), where the audit loses track.
- `Temporal`, `Iterator.zip`, `console.createTask` and `performance.timeOrigin` have none either.
- The audit is strong evidence for honest code, as #9067 says, not a guard against hostile code. js2 writes these texts.
- A program on a compiled library (`markOnCompiledLibrary`) still counts as running after unseen code.

## Review

A reader with fresh context (2026-12-27) compiled 34 programs with and without the fact, on both targets, and found no
different answer. The first version of the proof accepted a library whose global was itself a built-in, one whose global
had an accessor that changes a prototype, and one that throws a prototype. No shipped library does that. All three are
closed and are tests now. The exclusion of the web parts by their name became a rule about the functions that a text calls.

The proof ends as soon as one finding speaks against the library, and gives up after as many calls as the compiler's own
analysis (`MOST_CALLS`). With #9943 on main, the audit of `joint-iteration`, which stores under unknown keys, went on for
minutes. All 26 libraries together take 0.6 s now.
