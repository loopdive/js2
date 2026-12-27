---
id: 10008
title: "Keep source text in the data segment when function metadata is shared"
status: done
created: 2026-12-27
sprint: current
priority: high
reasoning_effort: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [8853, 9471, 9945]
---

# Store a shared function's source text once

The coordination thread reported a failure of the existing stored-text
test on main. On 05c131c29b9b0 the program still runs, but the segment
contains zero copies of the method marker and one of the nested function
marker. Sharing metadata moved a source-text read from the registered
initializer's argument list into a new constant. The text pass excludes
all globals read in constant expressions, including this special case.

## Implementation Plan

- Check the exact shape of the pending metadata created by
  `src/backend/wasmgc/program/pending-function-objects.ts`. Track the
  last argument of the registered source initializer separately from the
  name and other immutable arguments. Keep sharing the metadata.
- In `src/backend/wasmgc/texts/literal-texts.ts`, allow that operand
  to retain an unread text. Keep ordinary global dependencies, exported
  strings, incompatible types and ambiguous uses protected.
- Run the existing stored-text and metadata tests, including the
  executable Wasm and the exact binary marker counts. Cover a second
  consumer of the same text. Check the Redux driver on both backends
  and keep code size and runtime results separate.

## Verification

Reproduced the existing #8853 failure on 05c131c29b9b0 with one nested marker and no method marker. The fixed program validates, runs, contains one copy of each and shrinks from 103,874 to 102,480 bytes. The quick build has both markers as well. Type checking and all 17 tests across the stored text and metadata suites passed. New controls cover two descriptors sharing a literal, a repeated instruction in a second position, ordinary constants, exports, field mutability, representation and missing ownership. The Redux 5.0.1 benchmark modules before and after the patch compare byte for byte equal for WasmGC (223,684 bytes) and Linear (356,130 bytes). The historical direct build still traps on its first call. No runtime improvement is claimed.
