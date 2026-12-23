---
id: 8803
title: "Prepared: Number.prototype.toExponential() without fractionDigits (shortest digits)"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: compiler
sprint: current
goal: ir-full-coverage
# 2026-12-23 (#8803): one realm-callable row in the table every realm string callable is bound in. Its builder lives
# in its own runtime module; the row is the four lines that bind it.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# `toExponential()` without fractionDigits on the Prepared path

## Problem (measured)

Census (`prepared-census.mts --harness real`), 2026-12-23, main `97dabd64b`, Prepared IR standalone:
`built-ins/Number/prototype/toExponential` passes 13/15. The two others (`undefined-fractiondigits.js`,
`tointeger-fractiondigits.js`) hit the named run-time abort `Number.prototype.toExponential without fractionDigits`
that #8588 left for a finite receiver called without fractionDigits.

## Implementation Plan

**Spec.** §21.1.3.2 step 10 with fractionDigits undefined: n, e, f with f as small as possible such that
n × 10^(e−f) round-trips to x. These are the shortest round-trip digits, the digits ToString(x) already has
(Number::toString, Ryū).

**Design: rewrite ToString's text, generate no digit.**

- `formatDigits` (`src/ir/program/dynamic-number-format-methods.ts`) keeps its `FORMAT.absent = "shortest"` row. The
  abort arm becomes `shortest`: the existing `decimal` arm (the one Number::toString binding,
  `PREPARED_NUMBER_TO_STRING`), then the new realm callable `js.object.number-exponential-shortest` on that text. The
  non-finite test (`exactOrDecimal`) is unchanged.
- The callable's body is `buildNumberShortestExponentialBody`, in the new
  `src/runtime/wasmgc/values/number-shortest-exponential-body.ts` next to `number-exact-decimal-body.ts`. One pass over
  ToString's code units: copy the sign, write the significant digits (first to last nonzero) with a point after the
  first, count the exponent from the point's position, add ToString's own `e±k`, then write `e±k`. Zero answers
  `0e+0`. It reuses the shared emit idioms, `nativeStringBoundsInstrs` and the realm's `flatStringBindings`.
- Rejected alternative: count ToString's significant digits k and call the exact formatter with k − 1 fraction
  digits. Measured in node over all 2,098 powers of two and 2,000,000 random doubles, that differs from the shortest
  digits in 507 cases, all at a power of two (`2**-1017`: `7.120236347223045e-307` vs `…044e-307`), where the
  round-trip interval is narrower below than above. Giving the exact formatter access to `__num_ryu_digits` would
  route the Ryū resources into the realm through `native-realm.ts`, a hot file of the backlog lane.
- Wiring: one declaration (`ordinary-object-callables.ts`), the feature and provider ids (`contracts/manifest.ts`),
  one row (`native-source-objects.ts`), one boundary row (`scripts/compiler-boundaries.json`). Each edit sits in a
  region no open PR's diff touches (checked against the patches of the 184 open PRs, 2026-12-23).

**Acceptance.**

- `toExponential` 15/15; no pass→not-pass among the 168 files of `built-ins/Number/prototype/**`, and none on the ES5
  guard subset.
- Node agreement: `tests/issue-8803-prepared-to-exponential-shortest.test.ts` (every text shape, the powers of two
  where re-rounding fails, an argument that may be undefined, a wrapper, non-finite values). The abort case leaves
  `tests/issue-8588-prepared-string-html-to-exponential.test.ts`.
- Code quality: no second digit generator; the IR arm reuses the `decimal` arm and the existing non-finite test; no
  per-case branches in the IR.

## Result

Census (`prepared-census.mts --harness real --jobs 3`), 2026-12-23, base = main `97dabd64b`, branch = base + this
change:

| family (`built-ins/Number/prototype/`) | files | base | branch |
| --- | ---: | ---: | ---: |
| toExponential | 15 | 13 | 15 |
| toFixed | 16 | 14 | 14 |
| toPrecision | 17 | 17 | 17 |
| toString | 90 | 50 | 50 |
| toLocaleString, valueOf, own files | 30 | 28 | 28 |

0 pass→not-pass among these 168 files.

ES5 guard (`--jobs 2`, both sides run on 2026-12-23, base in a clean worktree at `97dabd64b`): the 152 ES5 files under
`built-ins/Number/` plus 100 random files of `/home/user/lanes/s5.txt` (seeded `shuf`), 252 files: base 239 pass,
branch 239 pass, 0 pass→not-pass (`/home/user/lanes/cmp.py`).

Binary size, Prepared standalone with the runner options, 2026-12-23 (bytes, base `97dabd64b` → branch):

| program | base | branch |
| --- | ---: | ---: |
| `(123.456).toExponential()` | 46,870 (aborts) | 47,439 |
| `(123.456).toExponential(2)` | 49,930 | 50,501 |
| `f(1.5, 1) + f(2.5)` through `x.toExponential(d)` | 51,858 | 52,429 |
| `toFixed` + `toPrecision` | 52,543 | 52,543 (same sha1) |
| string methods + `String(3.25)` | 56,262 | 56,262 (same sha1) |
| object read + `String(3)` | 43,614 | 43,614 (same sha1) |

Feature cost, not a regression: every program that calls `toExponential` gains ~570 bytes (+569 to +571 above), also
one that only calls `toExponential(2)`, because the realm's method body serves an argument that may be absent and so
holds the new callable. The cost buys the spec answer in place of a named abort. Programs without `toExponential` are
byte-identical (same sha1).

Follow-up: [#8808](8808-shared-scientific-exponent-writer.md) folds the three `e±k` writers into one and moves this
body onto the shared string scan: the scan move once #8648 lands, the exponent fold after #8460 (or inside it).
