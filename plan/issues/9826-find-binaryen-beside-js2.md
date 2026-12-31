---
id: 9826
title: "js2 finds the binaryen package beside itself, not only beside the folder it is called from"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: tooling
goal: ir-full-coverage
related: [1580, 9368]
---

# Binaryen beside js2

## Problem

With `npm install --prefix tools @loopdive/js2 binaryen` on Node 22, `node tools/node_modules/@loopdive/js2/dist/cli.js
app.js --target wasi -O` called from another folder prints "wasm-opt not available" and ships the program unoptimized.
The native build of issue 9368 needs Node 24.14, so npm leaves it out there. The `binaryen` package was looked up only from the
current folder.

## Implementation Plan

`src/wasm-opt-path.ts`: after the current folder, look for `binaryen` from js2's own file too, as for the native build.
`packagedExecutable` takes the places to look from, with js2's own as the default that both lookups share, and tries a
program that two places lead to only once. The order of the places before it stays,
and so does the choice on every machine that found an optimizer until now.

Acceptance: the lookup finds an optimizer with nothing on PATH and nothing in the current folder.

## Result

Done. Test: `tests/issue-9368-native-wasm-opt.test.ts`; without the change it fails where the native build is missing
(Node 22.24.0).
