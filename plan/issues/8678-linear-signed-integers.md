---
id: 8678
title: "Linear memory: distinguish null from signed 31-bit integers in private values"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: numbers
es_edition: multi
goal: ir-full-coverage
parent: 8379
related: [8381, 8427, 8647, 8674]
depends_on: [8647]
origin: "Acorn performance work and differential tests of the neutral integer operations"
---

# Distinguish null from signed 31-bit integers in private values

## Problem

The existing linear implementation of `integer.box` preserves bit 31.
WasmGC's `ref.i31` discards that bit and `i31.get_s` extends bit 30.
At df2370b08f35 the two backends disagree on 0x40000000 and on whether
0x80000000 and 0 box to the same value.

Private modules also materialize an explicit nonzero null for every
default reference local. A zero null would collide with boxed integer
zero unless both representations change together.

## Implementation Plan

- In `src/backend/linear/value-code.ts` canonicalize the payload before
  equality can observe it. For modules with private tags, use zero for
  null and a nonzero, reversible encoding for all 31-bit integers.
  Keep the public QuickJS integer tag and null value for external references.
- Use the existing boundary decision in `declared-types.ts` for constants,
  locals, default elements, nullable addresses, tests and casts. Reuse
  existing helpers. Keep default-element validation before any shortcut.
- In `tests/issue-8678-linear-signed-integers.test.ts` compare both
  backends on boundaries, equality, nulls and recycled storage. Check
  external values independently. Require a regression on the parent.
- Compare the unchanged Acorn parser with the parent and signed-only
  control. Measure module size and warm time separately, including V8
  and direct Wasm. Require exact ASTs, tokens, API and mutation outcomes.

The target structure and its acceptance criterion stand in [8647](8647-linear-private-type-tags.md),
which lands together with this issue.

## Result

The linear backend now discards the top bit while boxing. The neutral
producer promises an input that fits signed 31 bits. The wider boundary
tests exercise the backend defensively against WasmGC, which discards
that bit even for out-of-contract producers. The public encoding still
uses the QuickJS integer tag with a sign-extended payload. In a closed
module using private tags, the low bit distinguishes integer zero from
null. Locals and zero-filled reference arrays can use their initial bits
directly. The element type must still admit a default.

The two new linear checks failed on df2370b08f35. After the fix,
TypeScript and 208 tests in ten files passed. The dynamic type and
cast checks read the value back through a mutable anyref array. Both
Acorn builds matched 23 ASTs, 41,890 tokens, two API cases, three input
replacements and seven mutations. No full test262 run locally.

On Node 25.9.0, ARM64, 2026-12-23, the standalone O4 module shrank from
2,700,221 to 2,472,738 bytes. In a separate local integration with call
and branch profiles the module shrank from 2,873,701 to 2,676,815 bytes.
In that integration the full warm Acorn 8.16.0 self-parse took 5.797 ms
against 5.810 and 5.835 ms for two identical controls, 5.825 ms with
only the sign correction, 7.571 ms for WasmGC, 76.412 ms for the direct
path and 4.172 ms for V8. The paired time change was −0.53% across eight
groups (95% bootstrap interval −2.08% to +0.13%). The size saving is
clear. A runtime improvement is unproven.
