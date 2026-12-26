---
id: 9670
title: "Generators read by a built-in, and tagged templates in modules that import() loads"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [8139, 8894, 8955, 9612]
---

# #9670: Generators read by a built-in, and tagged templates in modules that import() loads

## Problem

Five of the eleven places at which the compiled eslint would throw at run time (compile of 2026-12-26) have two causes:

1. `new Set((function* () { for (const s of sets) yield* s; })())`: "a dynamic value flows into Generator<never, never,
   unknown> without a conversion". The checker types the operand of a `yield` from the place the generator is passed to.
   The generator itself hands every value on in the dynamic carrier, so nothing is converted there.
2. ``String.raw`…` `` in a module that only `import()` loads: "tagged template in code run on demand". The module global
   that holds a site's template object was planned for the modules of the startup only.

## Implementation Plan

- `src/ir/dynamic/source-dynamic-contracts.ts`: the operand of a `yield` lands in the carrier unless an annotation types
  the generator's result, the rule that `returnLands` has for a returned value; both ask one function.
- `src/ir/arrays/template-homes.ts`: every source with a module-init owns homes, but not the text of an `eval` or
  `Function` call, each run of which is a site of its own. The lowering no longer asks that a second time.
- Code quality: no new mechanism; one rule for returned and yielded values, one place that says which code has homes.
- Acceptance: `tests/issue-9670.test.ts`; the programs of `scripts/prepared-byte-identity.mts` stay byte-identical.

## Result

The cases of the test answer as in Node.
