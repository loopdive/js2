---
id: 7719
title: "acorn on the Prepared path: a self-parse acceptance check by AST digest"
status: done
completed: 2026-12-03
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: tooling
area: tests
goal: ir-full-coverage
parent: 7684
depends_on: [7696]
related: [7684, 7715, 7714]
assignee: "ttraenkler/L7715"
---

# #7719 — the acorn self-parse acceptance check

Child of #7684. No compiler change. It extends #7696's dogfood modules; it does not add a second driver.

## Problem

The acceptance of #7684 M1 is "compiled acorn parses like node-acorn". #7696 (`tests/dogfood/acorn-prepared-driver.mjs`,
`acorn-prepared-walls.mjs`) already builds that program: acorn as a Script, then a driver with one
`if (<path> !== <literal>) throw n;` per AST field. That does not scale to the input that matters most, acorn's own
231 KB dist file (the self-parse): #7696 measured 4,798 checks for the 20 corpus files (11,088 lines) and about a
minute of extra compile before the first refusal, and the self-parse AST is many times larger.

The check is expected to fail on `main` until the RegExp work of Codex Session B (#7369) lands; its failure has to
name the first refusal or abort, which the census of #7696 already reports.

## Implementation Plan

### Target structure

| Concern | Module | Change |
| --- | --- | --- |
| Digest | `tests/dogfood/acorn-prepared-driver.mjs` | `AST_DIGEST`: the source text of one dependency-free function `__astDigest(value)` → `{ count, hash }`. It walks a value like `checksOf` (fields in property order, positions included, `undefined` distinct from `null`), except that a literal's `value` is skipped, key included, whenever its `regex` or `bigint` field carries it (a side without RegExp or BigInt sets it to `null`), and folds a tag per value kind, each key, and each primitive's string form into a 32-bit FNV-1a (bitwise ops and `charCodeAt` only: no `Math.imul`, no `JSON.stringify`, nothing the Prepared path may not serve). The oracle side evaluates the **same text** (`new Function`) on node-acorn's AST, so the two sides cannot disagree by implementation. |
| Driver | same file, `generateDriver` | One new option, `digest`. With it, the checks of a valid input are its root fields except `body`, `body.length`, and per top-level statement `ast.body[i]` two checks (`count`, `hash` of `__astDigest(ast.body[i])`); the error checks are unchanged (they are few). `AST_DIGEST` is emitted once whenever `digest` is on (harmless when no input is valid). The check list keeps its shape, so `limit`, `breakCheck` and `locateFailingCheck` work unchanged, and a failing check names the first diverging top-level statement. |
| Self-parse input | `tests/dogfood/acorn-prepared-walls.mjs` | `selfParseInput(acorn)`: acorn's pinned dist text as the input, `{ ecmaVersion: 2025, sourceType: "module" }`. |
| Program form | same file | The compiled program is acorn in `form` (`"script"` = `scriptForm`, today, M1; `"module"` = the dist text with its export list, M2, once #7714 lands) plus the driver. One parameter, threaded through `main()` as `--form`; M2 is a one-word switch. |
| CLI | same file, `main()` | `--self-parse` adds the self-parse input. The digest is the default for every input set (lead decision 2026-12-03: the integration lane measured the per-field corpus driver, 4,798 checks, at 755 s / 11.4 MB / 10.5 GB RSS against 179 s / 3.7 MB); `--fields` opts into per-field checks to narrow a mismatch. `--locate` narrows a failing `digest[i]` check to its field by bisecting the per-field checks of `ast.body[i]` alone (`generateDriver`'s `statement` option; the self-parse's whole per-field driver would be 137,288 checks). The exit code is 1 unless the program compiles without abort bodies and its run completes. |
| Test | `tests/dogfood/acorn-prepared.test.ts` | Pure cases (no compile): the digest driver for `BASE_INPUTS`, the corpus and the self-parse completes when Node runs the Script form; `breakCheck` throws its number and `locateFailingCheck` finds it; a one-character change in an input's oracle AST changes its statement's hash; the `statement` option generates that statement's per-field checks only. One env-gated case (`ACORN_PREPARED=1`, form from `ACORN_PREPARED_FORM`, default `script`): compile acorn + the digest driver for the base inputs, the corpus and the self-parse on the Prepared path; on failure the assertion message is the census line naming the program-level refusal, the abort-body families, or the run's trap and frames, plus the `--locate` command (a standalone binary exports no exception tag, so the thrown check number is not readable). |

Reuses: `scriptForm`, `pinnedAcorn`, `checksOf`'s value rules, `generateDriver`'s check list, `locateFailingCheck`,
`PREPARED_OPTIONS`, `census`, `corpusInputs`. Removes nothing (no duplicate exists yet). No new file.

### Acceptance

- Node runs the digest driver for the base inputs, the 20 corpus files and the self-parse to completion; with
  `breakCheck` it throws the broken check's number; a perturbed AST fails the check of its own statement.
- `ACORN_PREPARED=1 npm test -- tests/dogfood/acorn-prepared.test.ts` on `main` fails with a message that names
  the first refusal (today: a RegExp refusal). It passes only on a tree where acorn compiles with **zero abort
  bodies** (an unreached stub fails the gate too) and parses the base inputs, the corpus and the self-parse to
  completion, and where the same program with `breakCheck` does **not** complete, so an empty or skipped driver
  cannot pass.
- `pnpm run dogfood:acorn-prepared --self-parse` reports the self-parse's check count, compile seconds and verdict,
  and exits 1 unless that verdict is a completed run without abort bodies.
- **Code quality:** the digest is one function whose text both sides run; `generateDriver` gains one option, not a
  sibling generator; no per-input branch outside `selfParseInput`; files stay within their size budgets.

## Result

Measured 2026-12-03 on the fix commit's tree (branch `248981bf` plus the review fixes; main `c091df9b`), this box
(4 cores). Every CLI row runs in the digest default.

| Command | Checks | Outcome |
| --- | --- | --- |
| `pnpm run dogfood:acorn-prepared --self-parse` (base + self-parse) | 865 (850 of them the self-parse's: 4 root fields, `body.length`, 2 × 422 statements, `error`); 7,591 program lines | REFUSED after 15.5 s compile (19 s wall): `regexp-constructor-unsupported: ir/from-ast: RegExp literal has no provider (<module-init>)` |
| `pnpm run dogfood:acorn-prepared --corpus` (base + 20 corpus files) | 373 (4,798 with `--fields`, #7696); 6,815 program lines | REFUSED after 9 s compile (12.5 s wall), same refusal |
| `ACORN_PREPARED=1 npm test -- tests/dogfood/acorn-prepared.test.ts` (base + corpus + self-parse; re-run on `de57e63b` plus the second review fixes) | 1,223 | Fails: `REFUSED after 29.2 s — regexp-constructor-unsupported: ir/from-ast: RegExp literal has no provider (<module-init>); to name the failing check, run …` |

Node runs the digest driver for the base inputs, the corpus and the self-parse to completion (the pure test case).
`--locate`'s per-field narrowing is not exercised yet: no run gets past the refusal.
