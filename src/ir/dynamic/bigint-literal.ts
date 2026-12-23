// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8335) A BigInt literal on the Prepared path is the realm's exact BigInt of its mathematical value (§13.2.3.1,
 * NumericValue of `NumericLiteral :: … BigIntLiteralSuffix`): one call of `BIGINT_LITERAL_HELPER` over the value's
 * decimal digits, which the checker's scanner already holds (a hex, octal or binary literal and numeric separators
 * are folded to decimal in the token's text). The legalization writes it as StringToBigInt of those digits
 * (`bigintLiteral`, dynamic-bigint.ts), the producer `BigInt("…")` has, so a literal is never truncated to 64 bits.
 */
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { BIGINT_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";

export function lowerBigIntLiteral(expr: ts.BigIntLiteral, builder: IrFunctionBuilder): IrValueId {
  const digits = builder.emitCoerceToExternref(builder.emitStringConst(expr.text.slice(0, -1)));
  return builder.emitCall(irRuntimeFuncRef(BIGINT_LITERAL_HELPER), [digits], irDynamic())!;
}
