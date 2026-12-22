// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7106 S1i, #7354 L0b, #7562) A direct call's argument count against its callee's formals (§10.2.11: a missing
 * formal is `undefined`; §13.3.8.1: every argument is evaluated, an extra one is visible only through `arguments`).
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irPublishExtrasReference } from "../core/closure-invocation-callables.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irVal, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import type { IrDirectCallLoweringPlan } from "../ast-lowering-plans.js";
import type { IrUnitId } from "../identity.js";
import { argumentsUsePlan, materializesStableArguments } from "../analysis/ast-scope.js";
import { countedArguments } from "./counted-arguments.js";
import { onPreparedDynamicLane, type LaneResolver } from "./function-object-lowering.js";

/**
 * How a direct call supplies its argument count, or `null` when this lowering cannot build it. The exact callee
 * declaration must be known ((#7926) a default is taken from the padded `undefined` in the callee's entry), so the argc
 * decision is the callee's, not a guess.
 *
 * - Under arity: legacy pads each missing formal with the canonical `undefined` and publishes `__argc = actual` when
 *   the callee reads its own `arguments`. Admitted only when every missing formal is the dynamic carrier (a concrete
 *   formal takes legacy's `0` sentinel, not `undefined`).
 * - (#7562) Exact arity, unselected (Prepared): the call publishes too, as a dispatched caller's count is still
 *   installed.
 * - (#7354 L0b) Over arity, on the Prepared lane: the actual count is published. A callee that observes extra positions
 *   (by a literal or, #7717, a run-time key) or (#8151) builds its arguments object also receives the extra values.
 * - (#8383) A callee with a rest parameter makes its Array of the count and the extras, so it receives both.
 */
interface DirectCallArityPlan {
  readonly publishArgc: boolean;
  readonly publishExtras: boolean;
}

export function directCallArityPlan(
  direct: IrDirectCallLoweringPlan,
  actual: number,
  cx: {
    readonly identityContext?: { readonly declarationByUnitId: ReadonlyMap<IrUnitId, ts.Node> };
    readonly resolver?: LaneResolver;
    readonly unselected?: true;
  },
): DirectCallArityPlan | null {
  const params = direct.signature.params;
  const over = actual > params.length;
  if (actual === params.length && !cx.unselected) return null;
  if (over && !onPreparedDynamicLane(cx.resolver)) return null;
  if (params.slice(actual).some((param) => param.kind !== "dynamic")) return null;
  const binding = direct.target.binding;
  const declaration = binding.kind === "unit" ? cx.identityContext?.declarationByUnitId.get(binding.unitId) : undefined;
  if (
    declaration === undefined ||
    !ts.isFunctionDeclaration(declaration) ||
    declaration.parameters.length !== params.length
  ) {
    return null;
  }
  const { use, extras, computedReads } = argumentsUsePlan(declaration);
  // (#8151) An entry that builds its arguments object takes every extra into it.
  const objectArguments = materializesStableArguments(declaration, true);
  const rest = declaration.parameters.some((parameter) => parameter.dotDotDotToken);
  if (over && use === "other" && !objectArguments) return null;
  const publishExtras = over && (objectArguments || rest || (use === "indexed" && (extras.size > 0 || computedReads)));
  if (publishExtras && !cx.unselected) return null;
  return { publishArgc: rest || use !== "none", publishExtras };
}

/** The arguments a direct call passes, dense literal spreads expanded, before the caller's arity check. */
export function expandStaticSpreadArgs(args: readonly ts.Expression[], funcName: string): readonly ts.Expression[] {
  return (
    countedArguments(args) ??
    demoteToLegacy(
      "call-resolution-unsupported",
      `ir/from-ast: a direct call has a spread argument of a length only run time knows (${funcName})`,
    )
  );
}

/** Publish only after every supplied expression has run. Nested calls share the same invocation state. */
export function publishDirectArguments(
  plan: DirectCallArityPlan | null,
  builder: IrFunctionBuilder,
  args: IrValueId[],
  expressions: readonly ts.Expression[],
  formalCount: number,
  readExtra: (expr: ts.Expression) => IrValueId,
  discardExtra: (expr: ts.Expression) => void,
): void {
  if (!plan) return;
  const extras: IrValueId[] = [];
  for (const expr of expressions.slice(args.length)) {
    if (plan.publishExtras) extras.push(builder.emitCoerceToExternref(readExtra(expr)));
    else discardExtra(expr);
  }
  while (args.length < formalCount) args.push(builder.emitDynUndefined(JS_TAG_IDS.Undefined));
  if (plan.publishExtras) {
    const count = builder.emitConst({ kind: "i32", value: formalCount }, irVal({ kind: "i32" }));
    builder.emitCall(irPublishExtrasReference(extras.length), [count, ...extras], null);
  } else if (plan.publishArgc) {
    builder.emitDynPublishArgc(expressions.length);
  }
}
