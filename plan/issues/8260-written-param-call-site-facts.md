---
id: 8260
title: "A parameter the body writes keeps a call-site type fact (ordinary pipeline, standalone miscompile)"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [6958, 4177, 743, 7306]
assignee: "claude/laughing-rubin"
---

# A written parameter keeps a call-site type fact

## Problem

On upstream main `9eaea0239f` (2026-12-15), ordinary pipeline,
`--target standalone`, these programs return 0 where JavaScript returns 1:

| case | program | JS | before |
|---|---|---|---|
| MM3 | `function f(x) { x = "s"; return x; }` … `typeof f(1) === "string"` | 1 | 0 |
| MM3b | `function f(x) { x = "s"; return x + 1; }` … `f(1) === "s1"` | 1 | 0 |
| MM4 | `function g(y) { return y; } function f(x) { x = "s"; return g(x); }` | 1 | 0 |
| Y | `var A = function A(n) { n = "s"; this.x = n; }; var a = new A(1);` | 1 | 0 |

The value passed at the call sites (`f(1)`) types the parameter as a number
and that fact is applied to its later reads, although the body assigns a
string to it. The Prepared whole-program path already answers correctly.
Re-measured on `ab3684f3` (2026-12-21): same result.

## Root cause

Two independent mechanisms (each was turned off in turn to find which case
it decides):

1. **`inferParamTypeFromCallSites`**
   (`src/codegen/declarations/param-return-inference.ts`) decides MM3, MM3b
   and MM4. Legacy registers `f` as `(param f64) (result f64)`. The IR's
   implicit-param resolver (`makeIrImplicitParamTypeResolver`,
   `src/codegen/index.ts`) uses the same answer: the IR claims `f`, then
   `from-ast` fails after the claim ("assignment to x (f64) got string").
   The only write check in it (`paramWrittenInBody`, #6958) covered
   user-struct narrowings only, and it was a second write scanner next to
   the shared write index.
2. **`seedParamType`** (`src/ir/propagate.ts`) decides Y. It seeds the
   interprocedural lattice for `buildIrUnitTypeMap` and the constructor
   graph (`computeFnctorGraphCtorParamFacts`,
   `src/legacy/ir-bridge/fnctor-method-edges.ts`). It joins call-site
   argument types onto a parameter whatever the body does with it.

The rule that was missing already existed in `collectLatticeParamFacts`
(`src/ir/numeric/lattice-param-facts.ts`): only a parameter that is never
written gets a fact.

## Implementation Plan

- **Module:** the rule lives in `src/ir/numeric/lattice-param-facts.ts`, next
  to its existing write index (`writeIndexOf`). It is exported as one
  predicate, `parameterIsWritten(param)`. It answers true for:
  - `localIsRewritten(param)`, which already fails closed on a direct `eval`;
  - the function's own `arguments` object, as the existing
    `argumentsUsePlan` (`src/ir/analysis/ast-scope.ts`) classifies it: an
    `arguments[i] = v` store at the parameter's index, or a use it cannot
    classify (an alias, an escape). In sloppy code that object writes the
    mapped parameter, and #6958's scanner counted such stores.
- **Users:**
  - `collectLatticeParamFacts` switches to the predicate, so the rule is
    spelled once.
  - `seedParamType` seeds an unannotated written param as `dynamic`.
  - `inferParamTypeFromCallSites` returns no type for a written parameter.
    It and `inferImplicitAnyParamType` now receive the
    `ts.ParameterDeclaration` instead of an index. Every caller already held
    it, so their index round-trips are deleted.
- **Duplicates removed:**
  - `paramWrittenInBody`, `isIdentifierWritePosition` and
    `isIdentifierWritePositionExpr`: a second write scanner with a whole-file
    scan per query.
  - The whole-file `paramHasConcreteAnnotation` name scan. It now reads
    `parameter.type` directly. That is also a correction: the scan answered
    for the first declaration of that name, never for an annotated function
    expression. Only the fnctor caller can reach an annotated parameter.
  - `userObjectStructDomainUnproven` keeps only its fnctor-representation
    hole.
- **Not changed:**
  - An annotated parameter. The annotation is authoritative.
  - The direct-AST path's other narrowing routes.
  - A call that omits the argument (`f(1); f()`) still leaves a number fact
    in `buildIrUnitTypeMap`. No result changed in the cases tried, so it
    stays out of scope.
  - Writes are matched by name, unresolved, like `collectLatticeParamFacts`
    already did. A write to a shadowing binding (`function g(x) { x = 1 }`
    nested in `f(x)`) also withdraws `f`'s fact. That costs precision, never
    correctness.
  - Mapped `arguments` aliasing itself (`arguments[0] = "s"; return x;`)
    is still wrong with mixed callers on main. That is unrelated to type
    facts and is not fixed here.

### Acceptance criteria

- The five programs (with the MM1 control) agree with JavaScript:
  `tests/issue-8260-written-param-call-site-facts.test.ts`.
- **Code quality:**
  - one write index and one predicate for "parameter written";
  - no new scanner;
  - no size-budget grant;
  - net code shrinks.

## Result

Adversarial review (fresh-context agent, diff and plan only): first verdict
**not met**, with five should-fix findings and four nits. Resolution:

| finding | resolution |
|---|---|
| second `arguments` write detector | fixed: reuses `argumentsUsePlan` |
| `inferImplicitAnyParamType` index round-trip | fixed: takes the parameter |
| unresolved name match loses precision | accepted: same rule as `collectLatticeParamFacts`; listed above |
| annotation check behaviour change | listed above |
| stale `seedParamType` comment | fixed |
| write index lives in the #4177 module | follow-up: move it with `localIsRewritten` to `src/ir/analysis/` |
| `writeIndexOf` doc | resolved: the index is unchanged |
| inline `indexOf` in the fnctor graph lookup | fixed: named `paramIndex` |
| thin tests | added a shadowing-name case; an `arguments` case fails on main for the aliasing gap above |

- All five programs plus a numeric-rewrite control agree with JavaScript.
- Scoped existing suites pass: #1131, #1845, #1231, #2867-s2, #3268, #3471,
  #3520, #4177, #7306, #743-ctor-sites, #4250, #6958, #4530, #7106-fallout,
  #4117, #7338, #7562, #7717, #8151.
- Three failures happen identically on unmodified main, so they are not
  regressions:
  - #3548 "collapsed 2-line repro";
  - #4155 census;
  - #743 dts-seeds "flag on".
- Gates: typecheck, lint, LOC and function budgets (no grant), coercion
  sites, oracle ratchet, dead exports, IR fallback budget.
- Diff: +58/−172 lines in `src/`.
- Cost: a parameter that the body writes, whose callers pass numbers
  (`n = n | 0`), now keeps the dynamic carrier instead of f64.
