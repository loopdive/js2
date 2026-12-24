---
id: 8416
title: "IR: an i32-pure name counts only where it means an int32 variable"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: bugfix
area: ir
goal: correctness
parent: 8366
related: [3741, 3758, 8049, 8369]
assignee: "ttraenkler/claude-ir-dependence"
---

# #8416 — i32-pure names per binding

## Problem

`computeI32PureNames` (#3758) answers "does this name always hold an int32?" with a set of names for a whole function.
Its two proofs look at one variable each, so another variable of the same name takes over an answer that is not its own:

| Program | JS | `main` |
| --- | --- | --- |
| `let s = 0; for (let i = 0; i < 4; i++) s += i; { let i = 4294967297; s += (i + 1) \| 0; } return s;` (Prepared) | 8 | -2147483642 |
| `let s = 0; for (let i = 0; i < 4; i += 0.5) { const j = i; s += (j * 4) \| 0; } return s;` | 56 | 48 |
| `const a = [1, 2, 3, 4]; … for (let i = 0; i < 4; i++) s += a[i]; for (let i = 0; i < 4; i += 0.5) … a[i]` | 14 | 10 |

The wrong values are silent. A store in the loop body (`i = 1.5`) has the same effect. #8369 lays more arrays out as
vectors, whose element index asks this set, so there it would turn correct programs into wrong ones.

## Implementation Plan

`src/ir/numeric/i32-pure-bitwise.ts` only; the consumers and both proofs stay as they are.

1. Collect the declarations the proofs cover: the counter of a loop `detectI32LoopVar` accepts, and a `let` or `const`
   statement's local that `collectI32CoercedLocals` names. Each has a scope: its loop, its block, or for a `var` the
   function.
2. A name counts only if every declaration of it in the function is one of these, every read of it is in the scope of one,
   and every other store into a counter is a `++`, a `--` or an int32 literal.
3. `collectI32CoercedLocals` takes any `for` counter that starts at an integer literal for an int32. A local that copies a
   name therefore counts only if that name does.

### Acceptance criteria

- The programs above agree with the JS engine on the ordinary and on the Prepared pipeline.
- No module that is correct today changes: Acorn and the benchmark suites are byte-identical.

## Result (2026-12-22)

- All programs of `tests/issue-8416-i32-names-per-binding.test.ts` agree with the JS engine on both pipelines.
- Acorn on the Prepared path: 23 of 23 exact ASTs, 2 of 2 API cases, module byte-identical to `main`. The 28 programs of
  `benchmarks/suites` are byte-identical too, or refused as before.

## Not covered

- The legacy statement lowering promotes a `var` counter to an i32 slot on its own evidence:
  `for (var i = 0; i < 4; i++) …; i = 4294967297; (i + 1) | 0` is still wrong on the ordinary pipeline. The Prepared
  pipeline has no such path.
- `for (let i = 2147483640; i <= 2147483647; i++)` does not end, because the counter's own slot is i32.
  For the same reason a counter that a store in the body takes past 2^31 (`i += 1500000000`) wraps.
- `let x;` read before its first store is `undefined`, which `| 0` makes 0. On the ordinary pipeline
  `let x: number; const y = ((x! as number) + 1) | 0; x = 5 | 0;` gives `y` the value 1, as on main; the Prepared
  pipeline refuses the untyped form.
