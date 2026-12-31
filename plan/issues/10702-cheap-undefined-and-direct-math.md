---
id: 10702
title: "One comparison tells `undefined`, and an unchanged Math method is called directly beside computed stores"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9709, 9690, 10446, 8832, 2979]
assignee: "ttraenkler/claude-octane"
---

# One comparison tells `undefined`, and an unchanged Math method is called directly beside computed stores

## Problem

Calls counted in one run of box2d (2026-12-31, on PR 10452's head 56b7c0b38f): 519,423 of `__extern_is_undefined`, 210,082 of
`__unbox_number`, 171,425 of `__box_number` and 66,620 of `__read_wide_key`.

- `Math.cos` and `Math.sin` in `b2Mat22.Set` were searched for on each of 24,829 calls. The program has a namespace with a property `Math`
  and stores under computed keys, so the proof by spelling (`foldsBuiltinMember`) gave up, although the analysis of objects knows that
  nothing changes `Math`.
- `undefined` had two forms: its one record, and a number box with the marker of an `undefined` that crossed an f64. Each test asked for
  both types, so a test of an ordinary object made two type checks.

## Implementation Plan

1. `programObjectFacts` (`src/ir/classes/sealed-program.ts`) names the methods of `Math` that no code changes, computed stores included
   (`builtIns.keepsMethods`), beside the same fact for `console`. `programAbsences` (`source-program-facts.ts`) uses it for direct calls where
   the spelling proves nothing. Code made from text, dynamic scopes and other realms stay outside; the last also for `console` now.
2. `buildBoxNumberBody` turns the marker into `undefined`, on the path that allocates. So no number box holds the marker, and
   `buildIsUndefinedBody` compares with the one record. The branches that looked for the marker in a box are removed: the second type in
   `buildIsUndefinedBody` and the "plain" read in `returnNumberCarriers`. The other tests for `undefined` no longer read the tag of its record,
   the only one of its type. A Float64 read from a buffer gets a quiet NaN, since bytes can spell the marker; `f[0] === undefined` was wrong
   for such bytes before.

Code quality: no new module; one mechanism for "what the analysis proves of a built-in's methods"; one representation of `undefined` less.

Acceptance: `tests/issue-10702-cheap-undefined-and-math.test.ts` answers as the engine, a program with computed stores calls `Math.cos`
without a search, and none of the eight Octane programs gets slower.

## Result

Least CPU time per run, alternating with the base (PR 10452), 2026-12-31, Node 22, in ms:

| Program | Base | Now |
| --- | --- | --- |
| box2d | 8.33 | 6.08 |
| raytrace | 0.839 | 0.656 |
| crypto | 4.19 | 4.03 |
| navier-stokes | 3.89 | 3.64 |
| deltablue | 0.193 | 0.176 |
| splay | 2.01 | 1.95 |
| earley-boyer | 104 | 99 |
| richards | 0.077 | 0.077 |
