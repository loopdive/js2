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
| Digest | `tests/dogfood/acorn-prepared-driver.mjs` | `AST_DIGEST`: the source text of one dependency-free function `__astDigest(value)` → `{ count, hash }`. It walks a value with the same rules as `checksOf` (fields in property order, positions included, a RegExp `value` skipped because `regex` carries it, `undefined` distinct from `null`) and folds a tag per value kind, each key, and each primitive's string form into a 32-bit FNV-1a (bitwise ops and `charCodeAt` only: no `Math.imul`, no `JSON.stringify`, nothing the Prepared path may not serve). The oracle side evaluates the **same text** (`new Function`) on node-acorn's AST, so the two sides cannot disagree by implementation. |
| Driver | same file, `generateDriver` | One new option, `digest`. With it, the checks of a valid input are its root fields except `body`, `body.length`, and per top-level statement `ast.body[i]` two checks (`count`, `hash` of `__astDigest(ast.body[i])`); the error checks are unchanged (they are few). `AST_DIGEST` is emitted once when any check uses it. The check list keeps its shape, so `limit`, `breakCheck` and `locateFailingCheck` work unchanged, and a failing check names the first diverging top-level statement. |
| Self-parse input | `tests/dogfood/acorn-prepared-walls.mjs` | `selfParseInput(form)`: acorn's pinned dist text as the input, `{ ecmaVersion: 2025, sourceType: "module" }`. |
| Program form | same file | The compiled program is acorn in `form` (`"script"` = `scriptForm`, today, M1; `"module"` = the dist text with its export list, M2, once #7714 lands) plus the driver. One parameter, threaded through `main()` as `--form`; M2 is a one-word switch. |
| CLI | same file, `main()` | `--self-parse` adds the self-parse input; `--digest` turns the digest on (implied by `--self-parse`). |
| Test | `tests/dogfood/acorn-prepared.test.ts` | Pure cases (no compile): the digest driver for `BASE_INPUTS`, the corpus and the self-parse completes when Node runs the Script form; `breakCheck` throws its number and `locateFailingCheck` finds it; a one-character change in an input's oracle AST changes its statement's hash. One env-gated case (`ACORN_PREPARED=1`): compile acorn + the corpus digest driver on the Prepared path; on failure the assertion message is the census line naming the program-level refusal, the first abort-body family, or the run's trap and frames. |

Reuses: `scriptForm`, `pinnedAcorn`, `checksOf`'s value rules, `generateDriver`'s check list, `locateFailingCheck`,
`PREPARED_OPTIONS`, `census`, `corpusInputs`. Removes nothing (no duplicate exists yet). No new file.

### Acceptance

- Node runs the digest driver for the base inputs, the 20 corpus files and the self-parse to completion; with
  `breakCheck` it throws the broken check's number; a perturbed AST fails the check of its own statement.
- `ACORN_PREPARED=1 npm test -- tests/dogfood/acorn-prepared.test.ts` on `main` fails with a message that names
  the first refusal (today: a RegExp refusal), and passes on a tree where acorn runs.
- `pnpm run dogfood:acorn-prepared --self-parse` reports the self-parse's check count, compile seconds and verdict.
- **Code quality:** the digest is one function whose text both sides run; `generateDriver` gains one option, not a
  sibling generator; no per-input branch outside `selfParseInput`; files stay within their size budgets.

## Result

Measured 2026-12-03 on branch head `ef179fd7` (main `c091df9b` plus the plan commit), this box (4 cores).

| Program | Checks | Outcome |
| --- | --- | --- |
| Self-parse input alone (`--digest`) | 850 (4 root fields, `body.length`, 2 × 422 statements, `error`); driver 296 KB | Node: completes |
| Base inputs + 20 corpus files, field by field (#7696) | 4,798 | — |
| Base inputs + 20 corpus files, `--digest` | 373 | Node: completes |
| `pnpm run dogfood:acorn-prepared --self-parse` (base + self-parse) | 865; 7,591 program lines | REFUSED after 15.4 s compile (29 s wall): `regexp-constructor-unsupported: ir/from-ast: RegExp literal has no provider (<module-init>)` |
| `ACORN_PREPARED=1 npm test -- tests/dogfood/acorn-prepared.test.ts` (base + corpus, digest) | 373 | Fails in 17.5 s: `refused: regexp-constructor-unsupported: ir/from-ast: RegExp literal has no provider (<module-init>)` |

The digest skips a RegExp `value` by its node's `regex` field rather than by `instanceof RegExp`, so the compiled
side needs no RegExp global; it differs from `checksOf` only when acorn sets `value: null` for a regex the host
cannot build, which neither side's digest then compares.
