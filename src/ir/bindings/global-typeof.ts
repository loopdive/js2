// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * from-ast's half of the `typeof <global>` fold proof (`realm/ambient-typeof.ts`): the tag of a global whose value is
 * known when the program is compiled, spelled by its bare name or (#8754) as a member of the global object.
 */
import ts from "typescript";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { realmIntrinsicTypeof } from "../functions/function-object-lowering.js";
import { AMBIENT_TYPEOF_TAGS, foldAmbientTypeofComparison } from "../realm/ambient-typeof.js";
import { createRealmEntryTypeof } from "../realm/realm-entry.js";
import { absentGlobalTypeof, classifyIdentifierRead, type IdentifierReadContext } from "./identifier-read.js";

type TypeofTag = "object" | "function" | "undefined";

/**
 * The constant `typeof` of a built-in global: a bare name (#7106 S1b), or (#8754) `globalThis.Map`; (#8781) of the
 * host's realm entry.
 */
export function globalTypeofTag<Binding>(
  operand: ts.Expression,
  cx: IdentifierReadContext<Binding>,
): TypeofTag | undefined {
  if (ts.isIdentifier(operand)) return identifierTypeofTag(operand, cx);
  const id = cx.resolver?.unchangedGlobalMember?.(skipOuterExpressions(operand));
  return id === undefined ? undefined : realmIntrinsicTypeof(id);
}

function identifierTypeofTag<Binding>(id: ts.Identifier, cx: IdentifierReadContext<Binding>): TypeofTag | undefined {
  if (cx.scope.get(id.text) !== undefined) return undefined;
  if (cx.resolver?.unboundGlobalName?.(id) !== undefined) {
    const entry = createRealmEntryTypeof(id);
    if (entry !== undefined) return entry;
  }
  if (cx.resolver?.isolatedSymbolBinding?.(id) === true) return "function";
  const read = classifyIdentifierRead(id, cx);
  if (read.kind === "realm-intrinsic") return realmIntrinsicTypeof(read.id);
  const tag = AMBIENT_TYPEOF_TAGS[id.text];
  if (tag === undefined) return undefined;
  if (cx.resolver?.isAmbientBinding?.(id) !== true) return undefined;
  if (cx.resolver?.isDirectModuleBinding?.(id) === true) return undefined;
  return tag;
}

/**
 * (#7106 S1b) The live arm of a `?:` testing `typeof <global>` against a literal: the selector admitted only that
 * one. A member of the global object keeps both arms: dropping one may drop the program's only function value.
 */
export function foldedTypeofConditionArm<Binding>(
  expr: ts.ConditionalExpression,
  cx: IdentifierReadContext<Binding>,
): ts.Expression | undefined {
  const folded = foldAmbientTypeofComparison(
    expr.condition,
    (id) => identifierTypeofTag(id, cx) ?? absentGlobalTypeof(id, cx),
  );
  return folded === undefined ? undefined : folded ? expr.whenTrue : expr.whenFalse;
}
