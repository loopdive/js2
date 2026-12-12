---
id: 7958
title: "Test primitive carriers directly for Prepared number conversion"
status: done
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7354, 7782, 7795]
sprint: current
---

# Test primitive carriers directly for Prepared number conversion

In Acorn, `readInt` repeatedly compares a character code with a digit boundary. Prepared must also handle an overridden `charCodeAt` that returns a string or an object. When the operand might be an object, the ToNumber builder tests for Object by ruling out every named carrier kind. It then tests Function and BigInt again to decide which values need special handling.

## Implementation Plan

- In `conversionBuilders.toNumber`, partition the kinds known for the once-evaluated operand using the existing `TO_NUMBER_ARM` table. When Object is among the kinds requiring conversion and primitive alternatives remain, test the unboxable kinds directly.
- Keep the existing object and callable coercion, BigInt handling, and specialized cases for a fully known operand.
- Compare generated code size on the same standalone Acorn corpus. Verify ASTs, the observable order of getters and coercion, out-of-range character codes, and representative JS-host and direct-compiler output.

## Verification

The six-process Acorn experiment used the December 12 port of the whitespace scanner, Acorn 8.16.0 and Binaryen O4 with preserved names. All 23 ASTs matched before and after the change. The raw module shrank from 2,906,244 to 2,882,922 bytes. The optimized module shrank from 2,880,596 to 2,848,691 bytes. Its 860 function bodies account for all 31,905 bytes saved. The bodies for `readInt`, `readToken_dot` and `readEscapedChar` shrank by 743, 261 and 949 bytes respectively.

In that run the paired warm wall-time reductions were 3.92% and 4.08% against two identical controls. The 95% intervals spanned −13.92% to +17.76% and −15.73% to +19.28% under concurrent machine load. The size reduction is reproducible. Runtime remains inconclusive.

The regression test compares the result and observable coercion order against Node in a fresh realm. It exercises negative zero, NaN, undefined, null, booleans, strings, objects, callables and an overridden method returning a numeric string. The implementation uses the same dynamic conversion path for objects and functions.
