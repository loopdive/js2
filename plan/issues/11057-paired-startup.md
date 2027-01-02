---
id: 11057
title: Keep both measured modules when only one evaluates startup ahead of time
status: done
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: high
task_type: bug
area: compiler
goal: performance
related: [9668, 10576]
assignee: ttraenkler/codex-astra-npm-pairs
---

## Implementation Plan

A prepared program with a mutable binding can initialize it at compile time in
one backend and leave the work to startup in the other. Both modules succeed.
The npm comparison loses the second module and the executable built from it.

In src/test262/test262-prepared-entry.ts separate the record of what was emitted
from the decision to reuse it as a separate build. Keep the startup decision
with the pair. Share the existing evidence and failure handling, with a single
registration per pair. Keep the existing rules for omitted steps. Do not
change compilation options or lower the program twice per backend.

## Acceptance criteria

- Both measured modules initialize a mutable binding and preserve updates.
- An independent build cannot reuse the second output on a startup mismatch.
- Existing pairs, failed compilations and omitted passes keep their contracts.
- Use the existing pair storage. No new pass, public option or per-package test
  in compiler code. Compare the bytes and results of actual npm drivers.

## Result

Measurements can use both successful outputs. Independent callers still
require identical startup decisions. The record stores that decision before
any caller can edit a flag. The final artifact observation shares the private
byte snapshot that already detects edits and still gives callers a fresh copy.

The unmodified package driver for entities measured all three targets with
one shared compile time and the expected result 3. Five test files passed
61 checks including changes to the returned bytes, original bytes and flags.
Two typed programs ran through 20 pairs of builds each. All previously
available outputs were byte-identical. Median process CPU times in ms were
18.56 and 18.22 with a mutable binding and 14.63 and 14.76 for arithmetic.
Concurrent builds were running. No general speed claim follows.
