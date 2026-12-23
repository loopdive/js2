---
id: 8719
title: "Prepared path: slice or concat beside a Symbol is refused where the program has no function value"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: arrays
goal: ir-full-coverage
sprint: Backlog
related: [8441]
# Not on main yet, so not in `related`: 8699 (the species a program gives Array), found while working on it.
---

# #8719 — `Symbol.iterator` beside `[1, 2].slice(1)` is refused

## Problem

```js
export function h(n) { const k = Symbol.iterator; return [1, 2, n].slice(1).length; }
```

On main 4d55a254a3 (2026-12-23, `compilePreparedBenchmark`, `standalone`) the program is refused: `physical setup cannot be
materialized (18 gaps): intrinsic callable js.closure.call:0 needs runtime function materialization; …
js.closure.call:1 …`. The same with `concat`. Without the Symbol it answers 2. With any function value in the program
(`const f = (x) => x`, or `map` in place of `slice`) it answers 2 as well.

## Cause

A program that holds Symbols reads `constructor[@@species]` in ArraySpeciesCreate (`readsSpecies`, `dynamic-symbol.ts`,
#8441) and constructs what it finds. Both steps end in the dispatcher of function values, `js.closure.call:N`: the
getter of the species and `constructValue`. The dispatcher exists only where the program creates a function value
(`ProgramObjects.functions`). `dynamic-value-legalization.ts` asks that for a call the source writes, but nobody asks it for
these two.

## Implementation Plan

- A program without a function value has no constructor of its own, and the getters it holds are built-ins. So the species
  is %Array%'s own, `undefined`, or another built-in, which `unlessBuiltinSpecies` ends by name.
- In `arraySpeciesCreate`, `constructed(species)` is written only where `program.objects.functions` holds. Else the species that
  is no built-in is the TypeError of `constructValue`.
- The getter: see how `readSymbolProperty` calls an accessor in such a program and use the arm for built-in getters alone.
- Look for other callers of `constructValue` and `readSymbolProperty` that a program without functions reaches.

### Acceptance

- The program above and the one with `concat` answer what JavaScript answers.
- `scripts/prepared-byte-identity.mts`: no program with function values changes a byte.
- Quality: the question "is there a dispatcher" is asked in one place for these calls.
