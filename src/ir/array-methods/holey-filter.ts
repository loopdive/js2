// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** IR lowering of `Array.prototype.filter` on an array with holes, which the resolver recognised. */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { asVal, irVal, type IrType, type IrValueId } from "../nodes.js";
import { IrUnsupportedError } from "../outcomes.js";
import type { ValType } from "../types.js";

const EXTERNREF: IrType = irVal({ kind: "externref" });

export interface HoleyFilterHost {
  readonly builder: IrFunctionBuilder;
  readonly funcName: string;
  /** The physical element carrier of the receiver, where it is a vector. */
  readonly elementValType: ValType | undefined;
  readonly lowerExpr: (expression: ts.Expression, expected: IrType) => IrValueId;
  /** The `this` of the callback, which the call leaves out. */
  readonly defaultThis: () => IrValueId;
}

export function lowerHoleyArrayFilter(expr: ts.CallExpression, recv: IrValueId, host: HoleyFilterHost): IrValueId {
  const { builder } = host;
  const refuse = (detail: string): never => {
    throw new IrUnsupportedError(
      "method-call-unsupported",
      "build",
      `ir/from-ast: sparse filter ${detail} (${host.funcName})`,
    );
  };
  if (host.elementValType?.kind !== "externref") refuse("receiver lost its externref carrier");
  const [argument] = expr.arguments;
  if (expr.arguments.length !== 1 || ts.isSpreadElement(argument!)) refuse("callback shape diverged after selection");
  const callback = host.lowerExpr(argument!, EXTERNREF);
  const type = builder.typeOf(callback);
  const callable = type.kind === "closure" || type.kind === "callable";
  if (!callable && asVal(type)?.kind !== "externref") refuse("callback is not a callable carrier");
  const packed = callable ? builder.emitCoerceToExternref(callback) : callback;
  return builder.emitCall(
    irRuntimeFuncRef("__hof_holey_array_filter"),
    [builder.emitCoerceToExternref(recv), packed, host.defaultThis()],
    EXTERNREF,
  )!;
}
