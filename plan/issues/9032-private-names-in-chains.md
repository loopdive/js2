---
id: 9032
title: "Prepared path: private names in optional chains, calls of parenthesized chains, fields without a semicolon"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8587, 9031]
---

# #9032 — Syntax TypeScript and the language disagree on

## Problem

Seven ES2020 and ES2022 test262 files are open for three small gaps (CI run of `cbb0964c`, 2026-12-24):

- `o?.#f` is refused: TypeScript reports TS18030, an error from before ES2022, and the IR has no lowering (4 files).
- `(a?.b)()` is refused, although `a` is its `this` (1 file).
- `class C { field method(){} }` compiles. It is a SyntaxError; TypeScript takes `field` for a misspelt keyword, and that
  diagnostic, TS1435, is among the tolerated codes (2 files).

## Implementation Plan

- `optional-chain.ts`: a member link with a private name reads through `privateMember`, split out of `privateReference`
  in `private-elements.ts`. The call of a parenthesized chain evaluates that chain first and takes its `this` from a cell
  the inner chain fills where it reads its last member.
- The strict Prepared entry drops TS18030 from its analysis, as it does TS2300 for `Function("a,a", …)`; the two share
  `withoutDiagnostics`. The direct AST path keeps the refusal: it would compile such a chain to a wrong value.
- `required-syntax.ts`: a class field followed by an element on its line needs its `;`.

Acceptance: the forms agree with node; no test262 file is lost; programs without these forms keep their bytes;
one walk over a chain for all its forms, and one reader of a private name for a plain member and a link.

## Result

Measured on 2026-12-24, IR path, standalone, on the branch of #9031:

- The seven files pass. Of 111 test262 files with optional chains or fields on one line, none is lost.
- The rule for fields, asked of the 9,962 test262 files that contain a class, matches no valid one apart from eight with
  Unicode 16 and 17 identifiers, which TypeScript's scanner does not know and which fail before and after.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as before.
- `tests/issue-9032-private-names-in-chains.test.ts` compares the forms with node; #8385 and #8587 no longer expect the
  refusals. `delete` of a chain is still refused, and so is the valid tag `` (o?.f)`x` ``.
