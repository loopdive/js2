// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The sites of the literal dynamic-code relation (`literal-dynamic-code.ts`), lowered. Admission already refused the
 * program unless every site lowers (`literalDynamicCodeSiteRefusal`), so each arm only emits its site: an eval runs
 * the called script that holds its text, a `Function` site makes a fresh function object of its source's declaration.
 */
import { irUnitFuncRef } from "./core/callable-bindings.js";
import type { IrFuncRef } from "./core/value-references.js";
import { ts } from "../ts-api.js";
import {
  emitFunctionDeclarationObject,
  type FunctionValueHost,
  type FunctionDeclarationUnit,
} from "./function-declaration-values.js";
import type { IrFromAstResolver } from "./from-ast.js";
import type { IrValueId } from "./nodes.js";

export interface LiteralDynamicCodeResolver {
  /** The authenticated eval entry for the live bindings read from this caller. */
  literalCallerEval?(
    call: ts.CallExpression,
  ): { unit: FunctionDeclarationUnit; inputs: readonly ts.Identifier[] } | undefined;
  /** A called script initializer; null means that its text has no instructions. */
  literalEvalCalledInit?(call: ts.CallExpression): IrFuncRef | null | undefined;
  /** The declaration unit that the dynamic Function constructor instantiates. */
  literalFunctionUnit?(site: ts.CallExpression | ts.NewExpression): FunctionDeclarationUnit | undefined;
}

/** The slice of the lowering context a site is lowered in. */
export interface LiteralDynamicCodeHost extends FunctionValueHost {
  readonly resolver?: Pick<
    IrFromAstResolver,
    "literalCallerEval" | "literalEvalCalledInit" | "literalFunctionUnit" | "closureCodeStrictness"
  >;
}

/** A site of the relation, lowered; undefined when the node is none. A `new` is only ever a `Function` site. */
export function lowerLiteralDynamicCodeSite(site: ts.NewExpression, cx: LiteralDynamicCodeHost): IrValueId | undefined;
export function lowerLiteralDynamicCodeSite(
  site: ts.CallExpression,
  cx: LiteralDynamicCodeHost,
  read: (id: ts.Identifier) => IrValueId,
): IrValueId | null | undefined;
export function lowerLiteralDynamicCodeSite(
  site: ts.CallExpression | ts.NewExpression,
  cx: LiteralDynamicCodeHost,
  read?: (id: ts.Identifier) => IrValueId,
): IrValueId | null | undefined {
  const evaluation = read && ts.isCallExpression(site) && cx.resolver?.literalCallerEval?.(site);
  if (evaluation && read) {
    const { unit, inputs } = evaluation;
    cx.builder.emitCall(irUnitFuncRef({ unitId: unit.unitId, name: unit.unitName }), inputs.map(read), unit.returnType);
    return null;
  }
  const init = ts.isCallExpression(site) ? cx.resolver?.literalEvalCalledInit?.(site) : undefined;
  // (#7363 A4) The eval's text, a called script of the program; `null` when the text runs nothing.
  if (init !== undefined) {
    if (init !== null) cx.builder.emitCall(init, [], null);
    return null;
  }
  // (#7487) CreateDynamicFunction's function object, named "anonymous"; a fresh one each time the site runs.
  const unit = cx.resolver?.literalFunctionUnit?.(site);
  return unit === undefined ? undefined : emitFunctionDeclarationObject(cx, unit, "anonymous");
}
