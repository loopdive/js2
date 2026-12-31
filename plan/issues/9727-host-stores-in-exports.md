---
id: 9727
title: "What the host stores in an exported variable is read by the program"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: modules
goal: ir-full-coverage
sprint: current
related: [9045, 9277, 9585]
---

# #9727: what the host stores in an exported variable is read by the program

A compiled module exports `export let J = 4` as a Wasm global that the host can write. After `instance.exports.J.value = 7` a function of the
module still computed with 4, on both backends. Two places took a global for one that only the program writes:

- `foldProgramConstants` (#9585) replaced reads of a `let` with one write by its value. Two rows of `issue-8948-sealed-instances` and
  `issue-9045-sealed-calls` are red on main since then.
- `ProgramRanges` (older) derived the integers that a global holds from the writes of the program, so `J | 0` stayed 4. In the same way
  `ProgramZeros` took it that nobody sees whether an exported variable holds `0` or `-0`.

## Implementation Plan

The entries of the program's ABI name what it exports. `optimizePreparedIrProgramIr` collects these ids and hands them to the pass and the
analysis: an exported global has no constant and no range (`placesOfHost` in `number-places.ts`), and its zeros are told apart. Globals that the
entry does not export keep both, also those that a module exports only to another one.

Acceptance: a store by the host is read, on both backends; programs without exported variables compile to the same bytes.
