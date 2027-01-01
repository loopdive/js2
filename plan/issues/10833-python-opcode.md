---
id: 10833
title: "Python AOT: use CPython instruction metadata and stack effects for _opcode"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10828, 10623]
---

## Problem

The original dis and opcode modules load _opcode at import time. Its
absence stops test__opcode, test_monitoring and the doctest import chain
before test discovery in the direct evaluator.

## Implementation Plan

Compile the pinned CPython 3.14.6 opcode tables and flowgraph stack
effect routines with the existing standalone WASI SDK builder. Read
the description tables from the same sources. Keep argument conversion
in the staged frontend and run the original Python modules unchanged.
Check regeneration, compare values and exceptions with the bundled
interpreter, and compare complete test module results on both backends.

## Result

The standalone kernel exports the eight predicates and the stack effect
function without host imports. The original opcode.py, _opcode_metadata.py
and dis.py come from the bundled CPython 3.14.6 library. The bytecode test
helper also needs set.union. It now shares single-pass construction with
set and frozenset. Module code and traceback frames share the same starting
position, fixing the co_firstlineno failure in test_opcodes. Byte widths,
compiler flags and opcode arguments share C integer conversion.

## Verification

- tests/issue-10833-python-opcode.test.ts covers the original dis decoder,
  opcode tables, stack calculations, errors, set union and module locations.
- The unmodified test.test__opcode (7) and test.test_opcodes (8) passed in
  full on Linear and WasmGC. With 27 regression modules the result was
  411/411 executions per backend. The reference has 375 distinct IDs because
  test_abc runs the same 36 names twice. The multiplicities matched.
- Direct comparisons covered codes -1 to 267 with three operand values
  and all three jump choices, plus signed 32-bit edge cases.
- test.test_dis still stops at code.replace(co_linetable=...). The evaluator
  cannot produce CPython bytecode or line tables for staged functions.
  No import-only result is counted as a pass.

## Integration after the temporary-file PR

The unittest driver changes to /tmp. A relative __file__ caused
test_setup_annotations_line to catch FileNotFoundError and pass without
calling compile. Publish absolute virtual paths so the same module source
is readable from every working directory. FileIO.readall now copies
the populated prefix of its private bytearray directly. This avoids
resizing a buffer with transient readinto views under suspended unittest
generators and keeps the general buffer export checks intact.

An independent unittest without the OSError handler opened the original
ann_module.py in /tmp, compiled it and observed line 1 on each backend.
The permanent test opens an imported source under the same conditions
with a suspended caller. Neither the upstream tests nor the driver change.
