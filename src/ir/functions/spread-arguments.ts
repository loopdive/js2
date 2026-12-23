// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8316, #8337) ArgumentListEvaluation (§13.3.8.1) of an argument list with a spread on the Prepared path: the
 * arguments from left to right, each spread's iterator exhausted before the next argument, into an Array only the call
 * site holds.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { IR_CLOSURE_ARGUMENT_LIST } from "../core/closure-invocation-callables.js";
import { iterateDynamic } from "../dynamic/dynamic-iteration.js";
import { iterationArray } from "../dynamic/iteration-array.js";
import { irVal, type IrValueId } from "../nodes.js";
import { IrUnsupportedError } from "../outcomes.js";

/** The dynamic value of an argument, or of the expression a spread argument iterates. */
type LowerArgument = (expression: ts.Expression) => IrValueId;

export interface SpreadHost {
  readonly builder: IrFunctionBuilder;
  readonly funcName: string;
  /** (#7557) Module-init installs the realm's built-in caller. */
  readonly realmBuiltinCaller: () => boolean;
}

/** The arguments as an Array and, read after it, their count. */
export function spreadArguments(host: SpreadHost, args: readonly ts.Expression[], lower: LowerArgument) {
  // The argument list reads its elements through the realm's caller.
  if (!host.realmBuiltinCaller())
    throw new IrUnsupportedError(
      "call-resolution-unsupported",
      "build",
      `ir/from-ast: a spread argument in a program that runs no top-level code (${host.funcName})`,
    );
  const { array, append, consume, length } = iterationArray(host.builder);
  for (const arg of args) {
    if (ts.isSpreadElement(arg)) iterateDynamic(host.builder, lower(arg.expression), consume);
    else append(lower(arg));
  }
  return { array, length };
}

/** The arguments as the argument list a closure is applied to. */
export function spreadArgumentList(host: SpreadHost, args: readonly ts.Expression[], lower: LowerArgument): IrValueId {
  const { array, length } = spreadArguments(host, args, lower);
  return host.builder.emitCall(
    irIntrinsicFuncRef(IR_CLOSURE_ARGUMENT_LIST),
    [host.builder.emitCoerceToExternref(array), length()],
    irVal({ kind: "externref" }),
  )!;
}
