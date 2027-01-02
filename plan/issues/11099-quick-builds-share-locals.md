---
id: 11099
title: "A recursion in a quick build goes a fraction as deep as in other builds"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bug
area: codegen
goal: npm-library-support
sprint: Backlog
related: [8757, 9477, 10080, 10402, 11039, 11041]
---

# #11099 — every build shares the slots of locals

## Problem

Twelve tests of `@babel/parser` 7.29.0 parse 25 nested arrow functions, and failed with "Maximum call stack size exceeded"
(2027-01-02, `tests/dogfood/own-tests/run.mjs --package @babel/parser`, a quick build). A frame is as large as its
locals, and `prefer: "quick-build"` (#9477) left out `shareLocals` (#8757) to save compile time. A function with 40
conditional statements recursed 74 levels deep, and 4,524 in a default build.

## Implementation Plan

- `src/compiler/prepared-lowering.ts`: `shareLocals` runs in every build, at its three places.
- `src/wasm/physical/large-reference-frames.ts`: the exception that shared only the frames with more than 4,096 locals of a
  quick build goes (#10402), and with it the second way to call `shareFunctionLocals`.

### Acceptance criteria

- The recursion of a quick build reaches more than half of the depth of a default build.
- A quick build takes no longer.
- Other builds keep their bytes.

## Result

Test: `tests/issue-11099-quick-build-recursion.test.ts`. Measured 2027-01-02 on 8304745ac with and without the change:

| Quick build | before | after |
| --- | ---: | ---: |
| levels of the function above | 74 | 3,654 |
| nested arrows that `@babel/parser` parses | 30 to 39 | 60 to 99 |
| `@babel/parser` in a program, bytes | 4,095,792 | 3,538,695 |
| the same, compile time | 59.8 s | 59.3 s |
| 12 playground examples, two runs | 5.8 and 6.1 s | 6.2 and 6.0 s |

On a compiled library, `shareLocals` takes 19 to 43 ms of a compile of 2.2 to 7.6 s (eight small programs, both
backends), and 100 ms in the first one of a process. The twelve tests nest 25 levels, which now leaves room for the
test's own frames; the package's score was not measured again here.
