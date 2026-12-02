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
  - `generateDriver(oracle, inputs, { limit, breakCheck })`: for each input, runs node-acorn and emits one
    `if (<path> !== <literal>) throw <n>;` per own field of every node (positions included) and per array length,
    or, for an invalid input, per field of the thrown `SyntaxError` (`name`, `message`, `pos`, `loc`, `raisedAt`).
    Value rules as in `ast-diff.mjs`: a RegExp or BigInt `value` is covered by the node's `regex` / `bigint`
    strings. `breakCheck` appends one failing check; `limit` keeps a prefix of the checks.
  - `locateFailingCheck(completes, total)`: bisects over `limit`. A run cannot name the check it threw, because
    an uncaught `throw <n>` reaches the host as an opaque `WebAssembly.Exception`.
- `acorn-prepared-walls.mjs` — the census and its CLI.
  - `PREPARED_OPTIONS`: the one option set #7684 pins for every acorn compile on this path.
  - `BASE_INPUTS` (one valid, one invalid program). The 20 corpus files come from `acorn-corpus-inputs.mjs`,
    which now holds the one listing of the corpus and its per-file options; `acorn-corpus.mjs` reads it too.
  - `PEELS`: one table, name → node rewrite, for the program-level refusals that hide the walls behind them;
    `peel()` is the one function that applies a row. A row is deleted when its wall is fixed.
  - `census(source)`: the program-level refusal, or the abort bodies grouped by refusal family, the abort-site
    count, and how the zero-import run ends.
- Reuses `setupAcorn` (pin and integrity check), `requiredPreparedFailure`, `requiredPreparedAbortBodies`,
  `requiredPreparedAbortSites`.
- Not reused: `acorn-standalone-compile.mjs`. It compiles the *module* form with exported canary functions
  through the ordinary `compile`; the Prepared path refuses exactly that (#7684 A2), so extending it would put
  two unrelated programs in one file. What it shares is the launch pattern (its own process with a raised heap
  limit), which the `dogfood:acorn-prepared` script entry follows.

Code-quality criterion: no per-wall branch outside the `PEELS` table; no second option set; the driver module
does not import the compiler, so its tests need no compile.

## Acceptance criteria

- [x] The generated driver for a valid and an invalid input, and for the 20 corpus files, completes when the
      Script form is run by Node itself (`tests/issue-7696-acorn-prepared-tools.test.ts`).
- [x] With `breakCheck` the run throws the broken check's number, and `locateFailingCheck` finds that number.
- [x] The peel table finds the site counts #7684 records: RegExp literal 15, `new RegExp` 5, `||` + function 2,
      `Symbol` guard 1.
- [x] The census reproduces #7684's measurements (below).

## Result

Measured 2026-12-02 on `origin/main` `d93a7ae7f5`, Node 22.23.5, `pnpm run dogfood:acorn-prepared`:

| Invocation | Result |
| --- | --- |
| no flags (acorn + 30 checks) | refused after about 5 s: `regexp-constructor-unsupported: RegExp literal has no provider` |
| `--corpus` (11,088 lines, 4,798 checks) | refused after 65 s, same refusal |
| `--peel regexp-literal,new-regexp,or-function,symbol-guard --statements 60` | compiled in 25.4 s, 417,581 bytes, 0 imports; 6 abort bodies; 592 abort sites; run ends `unreachable` in `kw` (module init) |

The last row equals #7684's 60-statement row (same byte count, bodies, sites and stop).

The test is a root test (`tests/issue-7696-acorn-prepared-tools.test.ts`), so the issue-tests job and the
pre-push hook run it; a test under `tests/dogfood/` is picked up by neither. Its only compiles are three programs
of one or two lines.

Known limit of the checks: a field the compiled parser *adds* to a node is not seen (`ast-diff.mjs` reports it as
`extra-field`). Seeing it needs `Object.keys` inside the binary, one more mechanism than acorn itself uses; add
a key-count check per node when M1 runs.

Bookkeeping: #7696 is listed in neither `plan/log/dependency-graph.md` nor `plan/issues/backlog/backlog.md`
(checked 2026-12-02), so neither changes.

Not done here: the whole peeled Script was not compiled (it did not finish in 1,500 s; #7695), so `--locate` and
the corpus driver are tested against acorn in Node and on a small compile, not on a compiled acorn. The corpus
driver adds about a minute before the first refusal; whether 4,798 checks belong in one program or in several is
a question for when the first input runs.
