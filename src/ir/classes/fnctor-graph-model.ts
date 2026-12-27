// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#743) Shared model for the fnctor-graph satellite: the working state every
// phase threads, plus the small AST predicates all of them need. Split out of
// `fnctor-method-edges.ts` when the field-slot lattice (the field/param mutual
// fixpoint) pushed that one file past the god-file ceiling. The satellite's
// concerns now sit side by side:
//
//   fnctor-graph-model.ts    - state + shared predicates (this file)
//   fnctor-field-writes.ts   - the field WRITE taxonomy and the definiteness walk
//   fnctor-field-lattice.ts  - field slots as lattice variables
//   fnctor-method-edges.ts   - graph construction, edges, and the fixpoint driver
//
// The rationale for the satellite as a whole (why not widen
// `buildIrUnitTypeMap`) is in `fnctor-method-edges.ts`; this module carries no
// policy of its own.

import { ts } from "../../ts-api.js";

export function unwrap(e: ts.Expression): ts.Expression {
  let cur = e;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isNonNullExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}
