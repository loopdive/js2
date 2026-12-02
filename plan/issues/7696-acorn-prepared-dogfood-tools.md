---
id: 7696
title: "acorn on the Prepared path: the M1 driver generator and the wall census as dogfood tools"
status: done
sprint: current
created: 2026-12-02
updated: 2026-12-02
completed: 2026-12-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: tooling
area: tests
goal: ir-full-coverage
parent: 7684
depends_on: []
related: [7684, 1710, 1712]
assignee: "ttraenkler/a1"
---

# #7696 — the M1 driver generator and the wall census

Child of #7684 (compile acorn with the IR path only). No compiler change.

## Problem

Every child of #7684 is accepted by "the next acorn wall moves". Until now that was measured with uncommitted
probes in two sessions, each with its own option set and its own way of stepping over a refusal. Milestone M1
also needs a program to compile: acorn as a Script plus a driver whose result is observable without any value
crossing the Wasm boundary.

## Implementation Plan

Two modules under `tests/dogfood/`, next to the existing acorn harnesses; one script entry in `package.json`.

- `acorn-prepared-driver.mjs` — pure, no compiler import.
  - `scriptForm(text)`: the dist module without its export list. Refuses an import or an `export` modifier, so a
    future acorn layout cannot be mis-stripped silently.
  - `generateDriver(oracle, input, parseOptions, { breakCheck })`: walks node-acorn's AST and emits one
    `if (<path> !== <literal>) throw <n>;` per primitive field and per array length. `breakCheck` appends one
    failing check (M1 acceptance criterion 3: a pass is not an empty run).
- `acorn-prepared-walls.mjs` — the census and its CLI.
  - `PREPARED_OPTIONS`: the one option set for every acorn compile on this path.
  - `PEELS`: one table, name → node rewrite, for the program-level refusals that hide the walls behind them;
    `peel()` is the one function that applies a row. A row is deleted when its wall is fixed.
  - `census(source)`: the program-level refusal, or the abort bodies grouped by refusal family, the abort-site
    count, and how the zero-import run ends.
- Reuses `setupAcorn` (pin and integrity check), `requiredPreparedFailure`, `requiredPreparedAbortBodies`,
  `requiredPreparedAbortSites`.

Code-quality criterion: no per-wall branch outside the `PEELS` table; no second option set; the driver module
does not import the compiler, so its tests need no compile.

## Acceptance criteria

- [x] The generated driver, appended to the Script form, completes when run by Node itself, and throws the
      broken check's number with `breakCheck` (`tests/dogfood/acorn-prepared.test.ts`).
- [x] The peel table finds the site counts #7684 records: RegExp literal 15, `new RegExp` 5, `||` + function 2,
      `Symbol` guard 1.
- [x] The census reproduces #7684's measurements (below).

## Result

Measured 2026-12-02 on `origin/main` `d93a7ae7f5`, Node 22.23.5, `pnpm run dogfood:acorn-prepared`:

| Invocation | Result |
| --- | --- |
| no flags (M1 program, 6,290 lines) | refused after 5.2 s: `regexp-constructor-unsupported: RegExp literal has no provider` |
| `--peel regexp-literal,new-regexp,or-function,symbol-guard --statements 60` | compiled in 24.2 s, 417,581 bytes, 0 imports; 6 abort bodies; 592 abort sites; run ends `unreachable` in `kw` (module init) |

The second row equals #7684's 60-statement row (same byte count, bodies, sites and stop).

Not done here: the whole peeled Script was not compiled (it did not finish in 1,500 s; #7695). The corpus files of
`tests/dogfood/corpus` are not wired in: `--input` takes one source text, and a corpus loop is worth adding only
once one input runs.
