---
id: 7899
title: "Fold the near-duplicate type-position predicates onto `isTypePosition` (shared/binding-writes.ts)"
status: in-progress
created: 2026-12-07
updated: 2026-12-07
priority: low
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [7898]
related: [7898]
assignee: ttraenkler/T-main-red
---

# #7899 — One type-position predicate

## Problem

#7898 moved `isTypePosition` to `src/shared/binding-writes.ts` and reused it from `prepared-class-refusals.ts` and
`closure-signature-flow.ts`. Its review of PR #7935 (finding M2) found two more predicates asking nearly the same
question, which the IR code-quality rule ("leave it better") wants folded in:

- **`isValueReference`** (`src/shared/intrinsic-prototype-writes.ts`) checks only the direct parent
  (`ts.isTypeNode(parent)`). It misses a name nested deeper in a type, such as a qualified name or a type argument.
- **`isTypeOnlyDomSurfaceSyntax`** (`src/ir/dom-capability.ts`) uses `ts.isPartOfTypeNode`, plus its own type-query
  and declaration-name checks.

## Probe (main cf7255e6, 2026-12-07)

`.tmp/probe7899.mts`: each predicate on the identifier `X` in 27 snippets. The middle column is
`!isValueReference(X)`, so `true` means "treated as not a value". The DOM column is a verbatim copy of the
unexported `isTypeOnlyDomSurfaceSyntax`.

| case | isTypePosition | !isValueReference | isTypeOnlyDomSurfaceSyntax |
| --- | --- | --- | --- |
| annotation `let a: X;` | true | true | true |
| alias rhs `type T = X;` | true | true | true |
| alias name `type X = number;` | true | true | true |
| interface body `interface I { p: X }` | true | true | true |
| interface name `interface X {}` | true | true | true |
| type-level typeof `let a: typeof X;` | true | true | true |
| typeof qualified `let a: typeof X.y;` | true | true | true |
| type argument `f<X>();` | true | true | true |
| as `v as X;` | true | true | true |
| satisfies `v satisfies X;` | true | true | true |
| type predicate `function f(v): v is X { return true; }` | true | true | true |
| extends (class) `class C extends X {}` | false | true | false |
| implements `class C implements X {}` | false | true | true |
| interface extends `interface I extends X {}` | false | true | true |
| computed key in type literal `let a: { [X]: number };` | true | false | false |
| qualified name in type `let a: X.Y;` | true | true | false |
| type parameter name `function f<X>() {}` | false | true | true |
| type param constraint `function f<T extends X>() {}` | true | true | true |
| value `f(X);` | false | false | false |
| value member object `X.y;` | false | false | false |
| type-only import `import type { X } from 'm';` | false | true | true |
| type-only import specifier `import { type X } from 'm';` | false | true | true |
| import equals qualified `import A = X.y;` | false | true | false |
| generic default `type T<U = X> = U;` | true | true | true |
| mapped type `type M = { [K in X]: 1 };` | true | true | true |
| indexed access `type I = Y[X];` | true | true | true |
| function type param `type F = (a: X) => void;` | true | true | true |

Disagreements, and which side is right:

| Case | Right answer | Wrong predicate(s) | Effect of the bug |
| --- | --- | --- | --- |
| `class C extends X` | value: `X` is evaluated at run time | `isValueReference` (it treats the `ExpressionWithTypeArguments` parent as a type) | a captured or spelled base class is missed by `closures.ts`, `function-declaration-values.ts`, `module-binding-script-var.ts`, `host-intl-classes.ts` and the prototype walk |
| `implements X`, `interface I extends X` | type | `isTypePosition` (it excludes every `ExpressionWithTypeArguments`) | over-conservative: a type name counted as a value |
| type parameter name `f<X>` | type | `isTypePosition` | over-conservative |
| `import type { X }`, `import { type X }` | type | `isTypePosition` | over-conservative |
| `let a: X.Y` (left of a qualified name) | type | DOM (`ts.isPartOfTypeNode` is false there) | over-conservative |
| `{ [X]: number }` in a type literal | type: never evaluated at run time | `isValueReference`, DOM | over-conservative |
| `import A = X.y` | TypeScript-only alias; `isValueReference`'s `QualifiedName` rule keeps it a non-value, unchanged | — | — |

## Implementation Plan

- **Survivor**: `isTypePosition` in `src/shared/binding-writes.ts`, widened to `(node: ts.Node)` (DOM asks it about
  property and element accesses too). It returns true when the node is:
  - inside a `TypeNode`, except the expression of a class `extends` clause, which is a value;
  - inside a type alias, interface or type parameter declaration (names, constraints, defaults);
  - inside a type-only import or export (`import type`, `import { type X }`, `export type`);
  - inside an `implements` clause or an interface `extends` clause.
  It stops at the first expression or statement, as today. No option is needed: every caller wants this one answer.
- **Callers**:
  - `isValueReference` (`src/shared/intrinsic-prototype-writes.ts`): `ts.isTypeNode(parent)` becomes
    `isTypePosition(identifier)`. Its other rules stay (binding-site names, member names, `QualifiedName`, labels).
    This fixes `class C extends X`.
  - `isTypeOnlyDomSurfaceSyntax` (`src/ir/dom-capability.ts`) is deleted; its three call sites ask `isTypePosition`.
  - Unchanged call sites: `prepared-class-refusals.ts`, `closure-signature-flow.ts`, and the five `isValueReference`
    callers (they get the fix through it).
- **Tests**: the probe becomes `tests/issue-7899-type-position.test.ts`, one row per snippet, asserting the right answer
  above; plus a row each for the `extends` fix through `isValueReference`.
- **Acceptance**:
  - one type-position predicate in `src/`;
  - gc and prepared byte identity IDENTICAL, or every changed program listed and explained by a fixed row above;
  - acorn M1/M2;
  - the callers' tests green;
  - fresh adversarial review per the IR quality rule.
