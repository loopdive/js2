---
id: 11021
title: "Website: the npm page shows linear memory, WasmGC and native side by side"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: xs
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
goal: npm-library-support
related: [11020, 10056]
---

# #11021: the npm page with every target

## Problem

The project lead on 2027-01-01: "The page should not be limited to one target." With #11020 it shows one WebAssembly target
beside the native program, chosen with the buttons of the performance page.

## Implementation Plan

- `npm-compat-data.js` gives every package its three builds, and nothing filters them. The choice of a target, and the code for
  a choice without figures, leave the npm page and the npm section of the homepage.
- The speed orders go by the faster of the two WebAssembly builds, then by the native program.
- The page says that the tests so far run only on the WasmGC build.

Acceptance criteria:

- [x] Every package shows linear memory, WasmGC and native, or one reason when all three stop for the same one.
- [x] Quality: less code than before; the performance page keeps its choice.

## Verification

`tests/issue-11020-npm-page-order.test.ts` checks the three builds on the page and on the homepage, whatever `?target=` says.
