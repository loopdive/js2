---
id: 8457
title: "Prepared IR path: one Object.defineProperty body per program instead of one per site"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: performance
area: ir
language_feature: object-define-property
goal: ir-full-coverage
sprint: current
parent: 7838
related: [8336, 8356, 8404]
---

# #8457 — one `Object.defineProperty` body per program

## Problem (measured)

The legalization of `Object.defineProperty` (`src/ir/program/dynamic-object-statics.ts`) expands its guards and, in a
program that uses `Proxy`, the whole Proxy arm at every site. Since #8404 a field of a derived class is such a site.

Bytes for one more site, from unoptimized binaries with 11 and 51 sites, head 13febfd796, 2026-12-22:

| Site | Program without `Proxy` | Program with `Proxy` |
| --- | --- | --- |
| A literal-key field of a derived class | 270 | 1,177 |
| A computed-key field of a derived class (head 27ce2c4dc0) | about 1,250 | 2,594 |
| The same field before #8404 (the realm's define alone) | 126 | 126 |
| `Object.defineProperty(t, "f", d)` in source | 193 | 1,098 |

So both sites expand the same way, and one helper serves both. The first computed-key field in a program that uses `Proxy` adds about
39 KB; that figure and the 2,594 are the reviewer's of #8356.

## Implementation Plan

- The legalized body of `Object.defineProperty` becomes one shared function per program, made on first use, with the
  carriers of object, key and attributes as parameters. `sharedArrayToString` and the other shared helpers of
  `dynamic-value-legalization.ts` are the pattern to extend; no second mechanism for shared bodies.
- A site keeps what only it knows: a constant key that needs no conversion or guard, and a receiver whose kind is known.
  Measure where a site with such knowledge is smaller inline before choosing the rule.
- The other statics with a Proxy arm may expand the same way. Measure them, and list them here instead of widening this
  change.

Order: after private fields.

Acceptance: a further site of either kind costs about as much as a call with its operands, the tests of #8166, #8336,
#8356 and #8404 pass, a program without such a site keeps its bytes, and no guard file is lost. Code quality: one body,
used by source calls and class fields alike.
