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
  /** The argument, behind the callee. */
  readonly argument: () => IrValueId;
  /** The argument may be evaluated ahead of the callee, and again behind it. */
  readonly argumentRunsNoCode: boolean;
  readonly call: (callee: IrValueId, argument: IrValueId) => IrValueId;
}

/**
 * (#9204) `receiver.test(argument)` or `receiver.exec(argument)` without a look-up of `test`, `exec` or `lastIndex`
 * where the receiver is a RegExp with the realm's own methods.
 */
export function lowerRegExpMethodCall(
  b: IrFunctionBuilder,
  method: RegExpMethod,
  receiver: IrValueId,
  ordinary: OrdinaryCall,
): IrValueId {
  const regexp = b.emitCoerceToExternref(receiver);
  const { callee, call } = ordinary;
  if (ordinary.argumentRunsNoCode) {
    const subject = b.emitCoerceToExternref(ordinary.argument());
    return answered(b, method, regexp, subject, probe(b, method, regexp, subject), () =>
      call(callee(), ordinary.argument()),
    );
  }
  // The receiver is asked before the argument runs and behind it. Any other call takes the ordinary way, with the callee
  // that was the method's value before.
  const index = b.emitConst({ kind: "i32", value: METHODS.indexOf(method) }, I32);
  const own = b.emitCall(irIntrinsicFuncRef("js.object.own-regexp-method"), [regexp, index], irDynamic())!;
  const isOther = b.emitRefIsNull(b.emitCoerceToExternref(own));
  const before = b.emitIfElseValue(isOther, callee, () => own, irDynamic());
  const argument = ordinary.argument();
  const subject = b.emitCoerceToExternref(argument);
  const missed = () => b.emitConst({ kind: "i32", value: -1 }, I32);
  const result = b.emitIfElseValue(isOther, missed, () => probe(b, method, regexp, subject), I32);
  return answered(b, method, regexp, subject, result, () => call(before, argument));
}

/** What `test` answers, 0 or 1, or where `exec` begins; -1 where the call has to take the ordinary way. */
const probe = (b: IrFunctionBuilder, method: RegExpMethod, regexp: IrValueId, subject: IrValueId) =>
  b.emitCall(
    irIntrinsicFuncRef(method === "test" ? "js.object.try-regexp-test" : "js.object.regexp-start"),
    [regexp, subject],
    I32,
  )!;

/** The value of the call whose {@link probe} is `result`. */
function answered(
  b: IrFunctionBuilder,
  method: RegExpMethod,
  regexp: IrValueId,
  subject: IrValueId,
  result: IrValueId,
  ordinary: () => IrValueId,
): IrValueId {
  if (method === "test") return regexpBooleanProbe(b, result, ordinary);
  const missed = b.emitBinary("i32.lt_s", result, b.emitConst({ kind: "i32", value: 0 }, I32), irBool());
  const match = () => {
    const start = b.emitUnary("f64.convert_i32_s", result, F64);
    return b.emitCall(irIntrinsicFuncRef("js.object.regexp-exec"), [regexp, subject, start], irDynamic())!;
  };
  return b.emitIfElseValue(missed, ordinary, match, irDynamic());
}
