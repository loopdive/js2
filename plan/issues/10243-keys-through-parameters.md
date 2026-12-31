---
id: 10243
title: "A key that a variable or a parameter hands on doesn't bring in the methods of all built-ins"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7628, 8968, 10220, 10221, 10225]
---

# #10243 — Keys through parameters

## Problem

Since #10221 a program holds the methods of all built-ins only where it asks an object for a key that the compiler can't
read. That was every key but a literal, so a helper `function get(object, key) { return object[key]; }` was enough, even
where all of its calls pass a text. With `-O3` on main 065101d8e, 2026-12-28, such a program takes 143,205 bytes on WasmGC
and 222,696 on linear memory; the same one with the keys written in place takes 121,723 and 176,295.

## Implementation Plan

- The realm analysis already knows what names hold: `nameKeyValues` follows variables, and through `callsInSight` what every
  call passes for a parameter. `knownNames` (`builtin-global-binding.ts`) gives that for some files of the program; it shares
  its core with `mayReadByKey`.
- `asked-keys.ts` asks with it only for the program's own files: the analysis tells names by their text, and js2's library
  has parameters called `key`, too.
- A key that is found this way stands as a plain text somewhere, and the IR doesn't show that it is a key. So `AskedKeys` lists
  these texts in place of the word "spelled", and `native-realm-requirements.ts` adds a use for each, as it did for "any".
- Correctness: `tests/issue-10243-keys-through-parameters.test.ts` and the tests of #10220, #10221 and #10225.
- Code quality: no new analysis, one helper for the two questions about what the names of some files hold.

## Result

Bytes with `-O3` on the same day, main 4b3deb2f9 with this change: the helper program 130,415 on WasmGC and 182,825 on
linear memory. The rest of the difference is the dynamic read itself.

A review with fresh context found one fault, repaired and tested: a local function named like a global (`String`) stood for the
global. It also asked for the analysis to run only where a key needs it: asked up front, it took 1.7 s on typescript.js.

## Left open

A key that is read out of a list (`keys[i]`, `for (const key of ["a", "b"])`) counts as unknown, as before.
