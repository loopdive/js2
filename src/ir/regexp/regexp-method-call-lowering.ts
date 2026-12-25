// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { regexpBooleanProbe } from "./regexp-range-test-lowering.js";

const [I32, F64] = [irVal({ kind: "i32" }), irVal({ kind: "f64" })];

/** The methods that the realm's `js.object.own-regexp-method` picks from, in its order. */
const METHODS = ["test", "exec"] as const;
export type RegExpMethod = (typeof METHODS)[number];
export const isRegExpMethod = (name: string): name is RegExpMethod => METHODS.some((method) => method === name);

/** What a call `receiver.method(argument)` does in the ordinary way. */
export interface OrdinaryCall {
  /** The [[Get]] of the method. */
  readonly callee: () => IrValueId;
  /** The argument, evaluated once, behind the callee. */
  readonly argument: () => IrValueId;
  readonly call: (callee: IrValueId, argument: IrValueId) => IrValueId;
}

/**
 * (#9204) `receiver.test(argument)` or `receiver.exec(argument)` without a look-up of `test`, `exec` or `lastIndex`
 * where the receiver is a RegExp with the realm's own methods, before the argument runs and behind it. Any other call
 * takes the ordinary way, with the callee that was the method's value before the argument ran.
 */
export function lowerRegExpMethodCall(
  b: IrFunctionBuilder,
  method: RegExpMethod,
  receiver: IrValueId,
  ordinary: OrdinaryCall,
): IrValueId {
  const regexp = b.emitCoerceToExternref(receiver);
  const index = b.emitConst({ kind: "i32", value: METHODS.indexOf(method) }, I32);
  const own = b.emitCall(irIntrinsicFuncRef("js.object.own-regexp-method"), [regexp, index], irDynamic())!;
  const isOther = b.emitRefIsNull(b.emitCoerceToExternref(own));
  const callee = b.emitIfElseValue(isOther, ordinary.callee, () => own, irDynamic());
  const argument = ordinary.argument();
  const otherwise = () => ordinary.call(callee, argument);
  const probe = (operation: "js.object.try-regexp-test" | "js.object.regexp-start") => () =>
    b.emitCall(irIntrinsicFuncRef(operation), [regexp, b.emitCoerceToExternref(argument)], I32)!;
  const unlessOther = (answer: () => IrValueId) =>
    b.emitIfElseValue(isOther, () => b.emitConst({ kind: "i32", value: -1 }, I32), answer, I32);
  if (method === "test") return regexpBooleanProbe(b, unlessOther(probe("js.object.try-regexp-test")), otherwise);
  const start = unlessOther(probe("js.object.regexp-start"));
  const missed = b.emitBinary("i32.lt_s", start, b.emitConst({ kind: "i32", value: 0 }, I32), irBool());
  const match = () =>
    b.emitCall(
      irIntrinsicFuncRef("js.object.regexp-exec"),
      [regexp, b.emitCoerceToExternref(argument), b.emitUnary("f64.convert_i32_s", start, F64)],
      irDynamic(),
    )!;
  return b.emitIfElseValue(missed, otherwise, match, irDynamic());
}
