---
id: 7877
title: "JSON.stringify misserialises a tuple held inside an array, object or union (not tuple-typed at the top)"
status: ready
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: ir-full-coverage
depends_on: []
# 2026-12-06: needs #7862 (PR #7908) on main first; the symbols cited below land with it. Promote to depends_on then.
related: [7862, 1599, 7871]
---

# #7877 — A tuple inside a container serialises wrongly

## Problem

#7862 serialises a value whose own type is a fixed-length tuple, and refuses one whose elements could hold another
tuple. A value that is not tuple-typed at the top but holds a tuple further in goes to the generic codec, which has no
arm for the closed `__tuple_N` struct. It prints `null` or drops the content.

This was found by #7862's review round 2 and is already wrong on main `a4ad900ac`, on both standalone and gc. This
issue fixes standalone only:

| source | Node | js2 |
| --- | --- | --- |
| `const a: [number, number][] = [[1, 3]]; JSON.stringify(a)` | `[[1,3]]` | element `null` |
| `const o: { x: [number, number] } = { x: [1, 2] }; JSON.stringify(o)` | `{"x":[1,2]}` | `x` dropped or `null` |
| an interface field of tuple type | as above | as above |
| `const t: [number, number] \| null = [1, 2]; JSON.stringify(t)` | `[1,2]` | `null` |

## Implementation Plan

1. **Measure first.** Count how often these shapes occur: the test262 JSON corpus and the npm-compat programs that
   call `JSON.stringify` on `Object.entries(...)`, typed records and so on.
2. **Pick the approach**, either:
   - (a) teach the codec a tuple arm, keyed by a finalize-time list of tuple struct types like
     `collectTupleArrayCarrierTypeIdxs` (#7020), with the same canonical-aliasing guard; or
   - (b) refuse at compile time whenever the value's type fact holds a tuple anywhere the operand path does not open
     itself, extending #7862's `tupleArmReads` / `codecReadsExactly` (`src/codegen/expressions/json-stringify-operand.ts`,
     landing with PR #7908).

   (a) fixes the output. (b) only trades a wrong answer for a refusal, and needs object shapes in the TS oracle's
   facts to be precise.
   Either approach is scoped to `--target standalone` / native strings. JS-host (gc) output stays byte-identical.
3. **Tests:** the four rows above on standalone, compared with Node. The gc rows assert unchanged output only.

**Needs the JS-host owner's OK (not the plan):** extending (a) to gc. That changes the bytes of gc programs that
stringify such containers, so it is offered as an option only after the standalone fix lands.
