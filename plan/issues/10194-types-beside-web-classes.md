---
id: 10194
title: "A program that uses URL or another web class keeps the proven types of its functions"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: proven-types
goal: performance
related: [9351, 9530, 10137, 10151, 10185]
---

# A program that uses `URL` or another web class keeps the proven types of its functions

## Problem

One `new URL(…)` brings the web library (#9351) into a program. The library has no proof that it leaves the built-ins
alone (#10137), so the program loses its own proofs, as beside `console.log` before #10185.

Measured on 2026-12-27 (main of 16:15 UTC, Node 25.9, 4 cores, `--target wasi -O`), milliseconds, two runs each:

| Program | Before | After | Node |
|---|---|---|---|
| `new URL(…)`, then 800 sums over a text of 14,000 characters | 485, 478 | 25, 30 | 46 |
| `new Headers(…)`, `new AbortController()`, then 20 million additions of small objects | 353, 405 | 361, 399 | 112 |

## Implementation Plan

What keeps the audit of #9067 from the proof, and where it changes:

- **Private names.** The object analysis takes a key that is not spelled for any property, also for `#record` of a `URL`.
  So what a private field holds counted as given to other code, and the audit of `URL` did not end. Only the code of a
  class can spell a private name: `spells` in `objects.ts` leaves them out. In turn, an ordinary key such as `"#a"`
  counts as one that is not spelled (`ordinaryKey`), so the two never meet. This holds for each program with private
  fields. An unknown object can still have such a name: `Outside.privateNames` holds all that the file
  stores under each, whatever object gets it, and a read, a call and a store through an unknown object use it.
- **Names of globals.** `defineClass` in `src/stdlib/web/values.ts` defined a global by `value.name`, which the proof
  can not tell. Each file spells the global that it defines now, with `globalClass` or `globalValue` for the descriptor.
- **Joined parts.** A program gets the parts of the web library that it needs as one text, one of 560. The facts hold the
  digest of each part (`SourceSupply.parts`). `provenLibraries` proves each part with those that it uses, which shows
  that it names no other one, and all proven parts together. A program with fewer parts has less code, and the
  analysis finds in less code nothing that it does not find in all of it.

- Quality: no list of parts in the compiler or in the proof; which are proven, the proof tells.
- Acceptance: `URL`, `Headers` and `AbortController` are proven, alone and together; test262 sources with keys such as
  `"#a"` keep their answers.

## Result

Proven: `URL`, `URLSearchParams`, `Headers`, `DOMException`, `btoa`, `atob`, `Event`, `CustomEvent`, `EventTarget`,
`AbortController`, `AbortSignal`, `ReadableStream`, `Blob`, `File`, `FormData`, `crypto`,
`Request`, `Response`.

Not proven: `structuredClone` stores under keys and calls methods that it finds in the program's objects.
`WritableStream` takes the audit over its limit of calls.

The second program does not gain: its time goes into the objects that each addition makes, not into unknown types.

Checked against real values with `checkClaims`: 250 small programs that let objects with private names escape, or have
ordinary keys such as `"#a"`, and four npm packages with private fields. No proven type was wrong.
