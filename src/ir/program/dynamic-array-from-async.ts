// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8415) Array.fromAsync(items, mapfn, thisArg) (§23.1.2.1) in the dynamic-value legalization: the start of its coroutine
 * (`async/array-from-async.ts`) and the steps of Array.from (`dynamic-array-from.ts`) that coroutine's frame calls
 * between its awaits (`array-from-async-helper.ts`).
 */
import { IR_DYN_ARRAY_FROM_ASYNC } from "../../shared/contracts/array-from-async-helper.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { created, defineAt, mapperTest } from "./dynamic-array-from.js";
import { getIndex, indexKey, setLength } from "./dynamic-array-like.js";
import { startCoroutine } from "./dynamic-async-functions.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { namedKey, operand, typeError } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, numberConst, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

const FROM_ASYNC = "Array.fromAsync";

/** Array.fromAsync: a missing argument is `undefined`, and every throw of its steps rejects the promise it answers. */
export function arrayFromAsync(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const operands = [args[0], args[1], args[2]].map((value) => operand(b, instr, value));
  const coroutine = b.fresh();
  return [
    ...operands.flatMap(({ instrs }) => instrs),
    {
      kind: "call",
      target: irRuntimeFuncRef(IR_DYN_ARRAY_FROM_ASYNC),
      args: [receiver, ...operands.map(({ value }) => value)],
      result: coroutine,
      resultType: CARRIER,
    },
    ...startCoroutine(b, instr, coroutine, result),
  ];
}

/** `IR_DYN_ARRAY_FROM_MAPS(mapfn)`: whether `mapfn` maps; one that is neither `undefined` nor callable is the TypeError. */
export function arrayFromMaps(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const { instrs, absent, valid } = mapperTest(b, instr, instr.args[0]!);
  return [
    ...instrs,
    statementIf(valid, [], typeError({ ...b, carrier: CARRIER }, `${FROM_ASYNC}: the mapper is not a function`)),
    { kind: "unary", op: "i32.eqz", rand: absent, result: instr.result, resultType: BOOLEAN },
  ];
}

/** `IR_DYN_ARRAY_FROM_CREATE(C[, length])`: the result C constructs with the arguments given, or a new Array. */
export function arrayFromCreate(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [receiver, length] = instr.args as [IrValueId, IrValueId?];
  if (length === undefined) {
    const zero = b.fresh();
    return [numberConst(0, zero), ...created(b, { instr, receiver }, [], zero)(instr.result!)];
  }
  const boxed = b.fresh();
  return [
    b.intrinsic(instr, "js.number.box", [length], boxed),
    ...created(b, { instr, receiver }, [boxed], length)(instr.result!),
  ];
}

/** `IR_DYN_ARRAY_FROM_GET(items, index)`: Get of the element of an array-like. */
export const arrayFromGet = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  getIndex(b, instr.args[0]!, instr.args[1]!, instr.result!);

/** `IR_DYN_ARRAY_FROM_DEFINE(array, index, value)`: CreateDataPropertyOrThrow. */
export function arrayFromDefine(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [array, index, value] = instr.args as [IrValueId, IrValueId, IrValueId];
  const [key, descriptor] = [b.fresh(), b.fresh()];
  return [
    ...indexKey(b, index, key),
    numberConst(FULL_DATA_DESCRIPTOR, descriptor),
    defineAt(array, key, value, descriptor),
  ];
}

/** `IR_DYN_ARRAY_FROM_SET_LENGTH(array, length)`: Set(`array`, "length", `length`, true). */
export function arrayFromSetLength(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [array, length] = instr.args as [IrValueId, IrValueId];
  const { instrs, key } = namedKey(b, "length");
  return [...instrs, ...setLength(b, instr, FROM_ASYNC, array, key, length)];
}
