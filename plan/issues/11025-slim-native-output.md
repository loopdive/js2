---
id: 11025
title: "Share repeated decisions in native function emission"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/ir-b
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: compiler
goal: maintainability
---

## Problem

The output layer is above its weekly limit. Look for repeated decisions in native function emission that can share a general rule.

## Acceptance

- Change only src/native/function-to-llvm.ts and this issue. Aim for 10 fewer counted output lines. No grants, packing, fast path removal or new cases.
- Show a smaller, clearer implementation, unchanged behaviour and byte-identical LLVM for representative affected paths. Run focused native tests, size and quality checks. Check compiler cost with matched inputs if the work changes.
- Report the before and after counts and commands. Stop and report if no safe reduction is available. Independent generality review before release.

## Implementation Plan

- In `FunctionTranslation` in `src/native/function-to-llvm.ts`, let the target label specify what a branch carries. Make a return branch to the function label. Keep the explicit incoming values on loop entry.
- Use one entry path for blocks and loops, one selection after decoding any type immediate, and one vector operation emitter after resolving the machine, ordinary or lane operation in order. Only a lane operation may read the lane byte.
- Compare complete LLVM text for representative Wasm modules against the unchanged compiler. Include result and void branches, block parameters, loops, selects and lane instructions. Time translation on identical assembled inputs and run the focused native suites.
- Use the repository line counter, layer report and quality gates. Preserve all fast paths and seek at least ten fewer code lines through shared decisions. Have a separate reviewer challenge the generality of the change before release.

## Result

A branch takes its operands from the target label. A return targets the function label. Loop entry already has its operands and passes them explicitly. Blocks and loops now share entry, and both forms of select share emission. Vector lookup still prefers the machine operation, then an ordinary operation, then a lane. Only a selected lane reads the extra byte.

Against main `d1664cb3fcbe5518105119a3570162db08bad5d3`, the file fell from 864 to 851 counted lines (980 to 967 raw). The output layer fell from 80,138 to 80,125 counted lines. No grants, removed fast paths or packed statements.

- All 30 full LLVM texts matched byte for byte (48,700 bytes). The PR includes the comparison script. It assembles 15 inputs once and runs both copies of `moduleToLlvm` for Apple arm64 and Linux x86-64.
- Node 25.9.0, 24 alternating pairs after warmup, 3,000 translations per batch. Medians were 33.423 ms before and 33.628 ms after. Median paired change was +0.19%, with 10 of 24 pairs faster. This measures emission only. It shows no clear speed improvement.
- A separate reviewer found no further generalization and verified 54 matching LLVM function heads and bodies using both machine models, including unequal loop parameter and result types, branch tables, multi-value returns and lane boundaries.
- The focused suites passed 33 tests. One Linux x64 case was skipped on macOS arm64. No broad build or test262 run for this task.

## Commands

Run the layer report on both revisions. For the matched emission comparison, run the script in the PR from the candidate worktree.

```sh
export LOC_GATE_BASE=d1664cb3fcbe5518105119a3570162db08bad5d3
pnpm run check:loc-budget -- --layers
pnpm run check:loc-budget
pnpm run check:func-budget
pnpm run check:flat-dir-budget
pnpm exec biome lint src/native/function-to-llvm.ts --diagnostic-level=error
git diff --check
node node_modules/vitest/vitest.mjs run --no-cache --maxWorkers=1 --minWorkers=1 tests/issue-9357-native-programs.test.ts tests/issue-9357-native-instructions.test.ts tests/issue-10818-native-outlined-branches.test.ts tests/issue-10122-shared-native.test.ts
```
