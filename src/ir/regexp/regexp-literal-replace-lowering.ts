// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";
import { stripParens } from "../../shared/binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";

/** Only these two operands can be delayed: their evaluation has no user effects
 * and the RegExp exists only if the original call needs it. */
export function lowerRegExpLiteralReplaceNoMatch(
  b: IrFunctionBuilder,
  args: readonly ts.Expression[],
  receiver: IrValueId,
  callee: IrValueId,
  ordinary: () => IrValueId,
): IrValueId | undefined {
  if (args.length !== 2) return;
  const regexp = stripParens(args[0]!);
  const replacement = stripParens(args[1]!);
  if (!ts.isRegularExpressionLiteral(regexp) || !ts.isStringLiteralLike(replacement) || replacement.text !== "") return;
  const text = regexp.text;
  const unit = text[1];
  if (text.length !== 4 || text.slice(2) !== "/g" || unit === undefined || "^$\\.*+?()[]{}|/".includes(unit)) return;
  const needle = b.emitStringConst(unit);
  const noMatch = b.emitCall(
    irIntrinsicFuncRef("js.object.can-skip-literal-regexp-replace"),
    [receiver, callee, needle].map((value) => b.emitCoerceToExternref(value)),
    irBool(),
  )!;
  return b.emitIfElseValue(noMatch, () => receiver, ordinary, irDynamic());
}
