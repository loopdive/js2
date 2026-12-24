// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { exactGlobalEvalCall, type ExactGlobalEvalCall } from "../../eval-call-shape.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import type { IrFunctionBuilder } from "../builder.js";
import { emitUnsupportedValue } from "../dynamic/unsupported-value.js";
import type { FunctionObjectLoweringHost } from "../functions/function-object-lowering.js";
import type { IrFromAstResolver } from "../from-ast.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { IrInvariantError } from "../outcomes.js";

/** What {@link lowerCertifiedGlobalEval} reads of the lowering context. */
interface GlobalEvalScope {
  readonly builder: IrFunctionBuilder;
  readonly funcName: string;
  readonly scope: ReadonlyMap<string, unknown>;
  readonly resolver?: Pick<IrFromAstResolver, "globalEvalTarget" | "isAmbientBinding">;
}

/** An eval statement the selection certified, on the pipeline that has an eval provider: a call of the provider. */
export function lowerCertifiedGlobalEval(
  call: ts.CallExpression,
  shape: ExactGlobalEvalCall,
  statementPosition: boolean,
  { builder, funcName, scope, resolver }: GlobalEvalScope,
  lowerString: (source: ts.Expression) => IrValueId,
): IrValueId {
  const broken = (gap: string): never => {
    throw new IrInvariantError("selection-preparation-mismatch", "build", `ir/from-ast: ${gap} (${funcName})`);
  };
  const target = resolver?.globalEvalTarget?.(call);
  if (!target || !statementPosition || resolver?.isAmbientBinding?.(shape.evalIdentifier) !== true || scope.has("eval"))
    return broken("certified global eval lost an owning predicate");
  const source = lowerString(shape.source);
  if (builder.typeOf(source).kind !== "string") return broken("certified global eval source is not a string");
  // A statement leaves the result unused, and the backend drops it.
  return (
    builder.emitCall(target, [builder.emitCoerceToExternref(source)], irVal({ kind: "externref" })) ??
    broken("global eval provider returned void")
  );
}

/** The shape of a direct `eval` whose text is known only when it runs. */
export function runTimeTextEval(call: ts.CallExpression): ExactGlobalEvalCall | undefined {
  const shape = exactGlobalEvalCall(call);
  return shape?.direct && constantStringValue(shape.source) === undefined ? shape : undefined;
}

/**
 * (#8981) A direct call of the realm's `eval` whose text is known only when it runs. Nothing can run that text, so a
 * String stops the program there and not at the start of the function that holds the call. Any other argument is the
 * answer (§19.2.1.1 step 2). Undefined for another call and for a text the source spells, which the relation of
 * `literal-dynamic-code.ts` admits or refuses.
 */
export function lowerRunTimeTextEval(
  call: ts.CallExpression,
  host: () => Pick<FunctionObjectLoweringHost, "builder" | "isPristineGlobal">,
  lowerDynamic: (expression: ts.Expression) => IrValueId,
): IrValueId | undefined {
  const shape = runTimeTextEval(call);
  if (!shape) return undefined;
  const { builder, isPristineGlobal } = host();
  if (!isPristineGlobal(shape.evalIdentifier)) return undefined;
  const value = lowerDynamic(shape.source);
  return builder.emitIfElseValue(
    builder.emitIntrinsic("js.value.is_string", [builder.emitCoerceToExternref(value)]),
    () => emitUnsupportedValue(builder),
    () => value,
    irDynamic(),
  );
}
