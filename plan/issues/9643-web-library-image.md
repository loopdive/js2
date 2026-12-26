---
id: 9643
title: "Quick builds take the classes of the web from a compiled library"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
depends_on: [9482]
---

# #9643 Quick builds take the classes of the web from a compiled library

## Problem

`console.log(new URL("http://a.b/c").href)` compiles for 14 to 19 s in a quick build (4-core cloud box, 2026-12-26,
branch of #9482 at b94550fd9). `URL` is written in JavaScript (`src/stdlib/web`, #9351), and each program that names it
compiles it again. #9482 ended that for the console, the timers and the encoders only.

## Implementation Plan

- `src/compiler/library-image.ts`: `WEB_IMAGE` is `HOST_IMAGE` with the parts of the web library, joined to one Module
  text by `joinWebLibrary`, as a program gets them. `withLibraries` makes both images.
- `scripts/js2-executable.mjs`: the executable holds both. `imageOf` takes the first that holds what a program needs, so a
  program without a class of the web stays on the small one.
- Default and fast builds do not change: on an image, a program loses proofs (#9482).

Acceptance: the same output with and without the image; the one-line program below compiles in under 3 s; programs without
a class of the web are byte-identical.

## Result

One run each, 4-core cloud box under load, 2026-12-26: the program above compiles in 2.5 s instead of 15.6 s, the whole
`js2 --prefer quick-build` command takes 5.0 s instead of 16.2 s. The output is the same with and without the image. The
Wasm file is larger (4.65 MB instead of 1.57 MB), and the executable grows from 251 to 264 MB. The image takes 102 s to
make, once per build of the executable.
