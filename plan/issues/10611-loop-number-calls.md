---
id: 10611
title: Inline bounded numeric readers at native loop calls
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

A native trace on mixed Array and Uint8Array reads shows a call in the
loop and a second call on the typed path. In an isolated LLVM experiment,
putting the reader and its leaf helper in the caller reduced the median
of two million reads from 6.08 to 2.58 ms. The two functions were picked
by hand. The compiler must pick useful calls from the program alone.

- In src/native, share the existing scan of call instructions that finds
  signature changes at tail calls in module-to-llvm.ts. Use the shared
  traversal agreed with the Bun lane in throwing-functions.ts. Move the decision
  into a small module. Use the existing signature and instruction reader.
  Bound the cost of expanding a direct scalar call in a loop and its
  indexed load. No names, particular function indices or training inputs.
- Keep the annotations local to eligible direct calls in function-to-llvm.ts.
  Preserve the tail ABI, exception checks, indirect calls and Wasm targets.
  Avoid another pass over bodies or parsing emitted LLVM text.
- Test the positive case and exclusions with assembled modules, and run
  native programs on real inputs. Compare code size, time and checksums
  for numeric reads and object comparisons with and without the earlier
  numeric changes. Check for overexpansion before adopting a rule.
- For the native comparison against Node, start collecting both streams
  immediately. The first macOS CI run lost the final diagnostic while
  waiting for stdout. Keep the full output and exit-code assertion.

## Result

The native backend uses the existing exception walk to find calls in
loops and signature changes on tail calls. It can ask LLVM to inline a
small numeric reader and one load at specific direct calls. The budget
of four requested copies is shared across wrappers. The WebAssembly
optimizer does not request these annotations.

The first version slowed integer and fractional arrays by 15.6% and 9.0%
on 05c011eb7c. The new rule declines the wrapper when another call follows
the probe without an intervening branch or return. On the mixed Array and
Uint8Array loop with the numeric changes from issues 10594, 10602 and
10607 the two reader calls and the nested probe call disappear on ARM64.
Five other calls to the same probe remain. The isolated change leaves
the boxed reader on the original baseline alone.

The type check and size limits passed. Nine native and LLVM test files
covered direct loads, shared wrappers, caught and escaping exceptions,
tail calls and executable behaviour. The run passed 151 tests with
three platform skips on macOS. The PR reports the paired measurements
separately for the original baseline and the combined changes.
