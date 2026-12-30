---
id: 10625
title: Reuse known integers under redundant rounding and disjoint extrema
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

A dynamic numeric property lookup bounds the magnitude with Math.min
and truncates it before the index check. The native code still computes
both operations after the integer proof for an index such as i & 7.

- Use the existing ranges in src/ir/passes/integer-math.ts. Reuse an
  integer operand for rounding and the winning argument of a binary
  minimum or maximum when the two integer ranges are strictly apart.
- Reuse the packed renaming helpers. Keep one walk for all arithmetic
  choices, one range lookup per operand and the existing signed-zero
  and NaN rules. Leave the checks on general numbers intact.
- Check both argument orders, chained operations, ties, NaN, signed
  zero, large integers, fractions and observable argument evaluation.
  Compare generated code and both Wasm targets with Node.
- Measure fresh processes in rotating order against main, Node and
  compiled Bun. Include real array misses and unchanged controls.

## Result

The proof uses the rounding operators from wide-values.ts. The integer
math pass forwards operands through the packed instruction buffers,
including integer divisions formed just before the pass. It compares
the ranges strictly so equal zeros cannot choose a different sign.

All 84 tests across six suites passed, including an IR check that failed
before the passes were reordered. On 622195245c, the native program that
caps byte values at the safe integer limit before dividing by three
lost ten ARM64 vector minimum instructions. Across 56 rotating pairs of
two million iterations it took 7.1% less time, winning 54 pairs. The
mixed Array and Uint8Array read took 4.1% less time in the paired median,
still behind Node 24 and compiled Bun 1.5. Other builds ran concurrently.
