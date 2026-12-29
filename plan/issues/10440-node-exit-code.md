---
id: 10440
title: "Validate process exit codes in WASI commands as Node does"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: medium
task_type: feature
area: stdlib
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9287, 9626]
# Regenerating the existing 2110-line Node inventory replaces only RUNTIME.entry (zero net lines).
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Process exit codes

The Node v24.24.0 test `parallel/test-process-exit-code-validation.js`
checks both process.exitCode and process.exit. A command using js2's
small process calls Number on every input, so it accepts the empty
string, arrays, booleans and BigInts. It remembers the original input
and treats an explicit undefined as if no argument had been passed.

## Implementation Plan

- Check the original bootstrap setter, validators and per-thread exit
  against Node v24.24.0. Use the existing WASI status and exit calls.
- Share validation between the setter and exit. Validate before mutating
  state, store the signed 32-bit value and pass its low byte to WASI.
- Compare both entry points with Node, including caught errors, omitted
  arguments, reset, invalid codes and large values. Check ordinary
  commands and measure generated code and performance on both targets.
- Keep process creation separate. Running the upstream test as a parent
  still requires a host executable and child process support.

## Result

Both WASI targets match Node on the compiled exit-code fixture. Its
seven invocation modes also matched Node v24.24.0 when built as a native
executable with clang without optimization. The status survives rejected
writes. The small process keeps a non-configurable accessor, and both
process implementations narrow the field after checking the value.
The full library uses its existing internal validators, then only the
final WASI exit operation.

The bundled original test compiled with the pending CommonJS, guest
paths, worker and child module changes. For both APIs the 17 child
inputs matched Node's exit status and error type and message, ignoring
Node's stack trace and the code annotation on the error heading. Two
additional non-numeric index controls exited with 100. The parent
still stops on process.execPath and cannot spawn the children itself.

The WASI process/files suite had an obsolete refusal for the entire vm
module. Both main and this branch identify the unsupported method
vm.runInThisContext. The updated assertion requires that method name.

For 100,000 assignments in 30 warmed alternating runs the median
fell from 1.695 to 1.032 ms on WasmGC and from 1.586 to 1.230 ms on
linear memory. A stdout-only command stayed byte-identical on both.
The detailed validation and descriptor cost space. A program that
only sets process.exitCode grew from 66,673 to 107,767 bytes on
WasmGC and from 99,357 to 166,465 bytes on linear memory.
