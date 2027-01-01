---
id: 10894
title: Test numeric truth before materializing a carrier
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: npm-library-support
related: [8069, 8099, 8678]
---

## Problem

The archived TypeScript 5.9.3 check and emit on fa140b988e28 (Truth589,
2026-12-31) counted 44,451 numeric box and truth pairs per warm invocation.
The carrier pass already knows the identity of the boxer. Specializing
the signed integer box first hides the original input from the truth test.

## Change

In the existing closed number pass match the registered unary Number box
immediately consumed by the registered ToBoolean in the same list. Keep
the producer and compare its absolute value with zero. For an untouched
signed i32 conversion test the integer before widening. No facts from a
profile establish types. A different consumer still gets its original
carrier. Check helper signatures before using the identities.

## Verification

- Execute the projected calls on signed boundaries, fractions, NaN, both
  zeroes, infinities and a subnormal. Preserve a same-signature isNumber.
- Keep the i31 assertion in #8099 meaningful with a string among the
  alternatives. Numbers and undefined alone can now stay in f64.
- Probe n602 on 913ed6c94efa, 2027-01-01. Across 20,000 iterations including
  NaNs, signed values and an effectful read, both targets kept the checksum
  129710 and 20,000 effects. Dynamic truth calls fell from 20,000 to zero
  and Number box calls from 60,208 to 40,208. Linear Wasm went from 58,685
  to 58,699 bytes and GC from 48,843 to 48,857. LLVM 22.1.8 on arm64 reduced
  executable text from 56,660 to 56,364 bytes. The paired median CPU time
  ratio was 0.826 in 48 short groups under load. This isolates numeric
  demand and does not measure a full TypeScript compilation.
