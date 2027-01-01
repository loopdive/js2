---
id: 10891
title: "A native program compares the processor's stack instead of counting a level"
status: done
created: 2027-01-01
completed: 2027-01-01
priority: medium
feasibility: medium
reasoning_effort: high
task_type: performance
area: native
goal: performance
sprint: current
updated: 2027-01-01
horizon: s
related: [10080]
assignee: "loopdive/claude-tsc"
layer-budget-allow-output:
  count: 81
  reason: "2027-01-01: the limit, the comparison and the calls from C around it are new; WebAssembly still needs the count, so nothing of it can go"
---

# A native program compares the processor's stack instead of counting a level

## Problem

A recursion without end throws a RangeError (#10080). WebAssembly does not show its stack, so the module counts a level: a function
that closes a cycle of calls loads `$stack_level`, compares it, stores the new level and stores the old one at its end, and tests
behind the count whether that threw. In the TypeScript compiler most functions are in such a cycle. A native program has the
processor's stack pointer and paid for the count all the same.

## Implementation Plan

- `src/native/stack-check.ts` (new): finds the function that counts by its name (`src/shared/contracts/stack-depth-abi.ts`, shared
  with `count-stack-depth.ts`) and its shape, and gives it another body: compare the stack pointer with `@stack_limit`.
- `function-to-llvm.ts`: the level has no reader left, so writes of it disappear and reads are 0.
- `module-to-llvm.ts`: a call from C sets the limit 4 MB below itself if none is set, and takes it away at its end, so each stack
  that C calls from has its own.
- The Wasm module does not change. A module linked with others keeps the count: its parts share no limit.
- Acceptance: every recursion that #10080 catches is caught in a native program, with and without clang's optimizer; the kernel below
  is faster; the head of a function and the call of one without operands are written in one place.

## Result

Measured 2027-01-01 on main de2e914a95, Linux x64, clang 18, `-O3` without training, three runs each, Node 25.9:

| | before | after | Node |
|---|---|---|---|
| visit a tree of 32,767 nodes 300 times, three small functions per node, inside `try` | 62 to 63 ms | 43 to 45 ms | 45 to 47 ms |
| `fib(32)` | 5.9 to 6.0 ms | 5.3 ms | 19.5 ms |
| program | 1,204,064 bytes | 1,195,872 bytes | |

A recursion of one small function may go 131,066 deep (Node 10,456). One outside of every `try` ends with an uncaught RangeError as in
Node, where the program contains a `try` that needs the check; it was "call stack exhausted" before.
