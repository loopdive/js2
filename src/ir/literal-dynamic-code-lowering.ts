// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The sites of the literal dynamic-code relation (`literal-dynamic-code.ts`), lowered. Admission already refused the
 * program unless every site lowers (`literalDynamicCodeSiteRefusal`), so each arm only emits its site: an eval runs
 * the called script that holds its text, a `Function` site makes a fresh function object of its source's declaration.
 */
import { irUnitFuncRef } from "./core/callable-bindings.js";
import { irDynamic } from "./core/types.js";
import type { IrFuncRef } from "./core/value-references.js";
import { ts } from "../ts-api.js";
import {
  emitSourceCallableObject,
  type FunctionValueHost,
  type SourceCallableUnit,
} from "./function-declaration-values.js";
import type { IrFromAstResolver } from "./from-ast.js";
import type { IrValueId } from "./nodes.js";

export interface LiteralDynamicCodeResolver {
  /** The authenticated eval entry for the live bindings read from this caller. */
  literalCallerEval?(
    call: ts.CallExpression,
  ): { unit: SourceCallableUnit; inputs: readonly ts.Identifier[] } | undefined;
  /**
   * (#7363 A2) The module-init of the called script that holds this direct eval's literal text
   * (`literal-dynamic-code.ts`): `null` when the text runs nothing; undefined when the call has no such script.
   * `completion`: the init answers the eval's completion value.
   */
  literalEvalCalledInit?(call: ts.CallExpression): { init: IrFuncRef | null; completion: boolean } | undefined;
  /** (#7487) The declaration unit of this literal `Function` site's source (`literal-dynamic-code.ts`); else none. */
  literalFunctionUnit?(site: ts.CallExpression | ts.NewExpression): SourceCallableUnit | undefined;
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
    // A caller eval's source is a function declaration of the program, so it has its own unit.
    const { unit, contract } = evaluation.unit;
    const callee = irUnitFuncRef({ unitId: unit!.id, name: unit!.name });
    cx.builder.emitCall(callee, evaluation.inputs.map(read), contract.returnType);
    return null;
  }
  const evaluationSite = ts.isCallExpression(site) ? cx.resolver?.literalEvalCalledInit?.(site) : undefined;
  // (#7363 A4) The eval's text, a called script of the program; `null` when the text runs nothing.
  if (evaluationSite) {
    const { init, completion } = evaluationSite;
    return init ? cx.builder.emitCall(init, [], completion ? irDynamic() : null) : null;
  }
  // (#7487) CreateDynamicFunction's function object, named "anonymous"; a fresh one each time the site runs.
  const unit = cx.resolver?.literalFunctionUnit?.(site);
  return unit === undefined ? undefined : emitSourceCallableObject(cx, unit, "anonymous");
}
