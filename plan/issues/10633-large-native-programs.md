---
id: 10633
title: Build native commands whose LLVM text exceeds the host string limit
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: backend
sprint: current
goal: performance
related: [10145, 10303, 10626]
assignee: "codex/astra-llvm-limits"
---

## Problem

The native command build joins all definitions into one string. The complete TypeScript and ESLint npm
commands exceed that limit. The earlier successful measurements used a separate local native backend.

## Implementation Plan

Use the translated definitions to bound the text passed to clang. Give each definition one owner and
declare it in the other parts. Preserve the existing single module for ordinary commands. Reuse the
runtime, object store and linker. Exercise the split on small programs with a reduced budget and verify
the original large commands against the upstream replies.

## Results

The command build now partitions translated variables and functions before joining large LLVM strings.
The first file owns the entry points and the exception variable they alias. Other files use the existing
hidden linkage and declarations. Ordinary commands still use wholeModule. Each indivisible definition
and the declarations it needs must still fit in a string. Separate files limit cross-file inlining.

Verified on main 64d1b9b756 plus this change, macOS arm64, Node 25.7.0. Use the
[original npm drivers](https://github.com/js-runtimes/js-runtimes.github.io/tree/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench/programs)
from the joint WasmGC, Linear and Native build in #10626. Check the stored Linear bytes against
both native and Linear hashes and use buildCommand with optimize false. Each executable gave the
expected output on the first and second calls in the same process.

| Command | Linear bytes | Executable bytes | Length and checksum |
| --- | ---: | ---: | --- |
| ESLint 10.17.0 | 70,282,338 | 128,702,896 | 4468 603287762 |
| TypeScript 5.9.3 | 164,931,077 | 275,069,472 | 21738 1250570857 |

These are correctness checks only. The earlier optimized timings used a separate backend.
The regression in tests/issue-10633-large-native-programs.test.ts forces small parts with both
optimization settings and compares ordinary LLVM output byte for byte.
