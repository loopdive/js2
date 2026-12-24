// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8358) What every iterator helper of %IteratorPrototype% (§27.1.4) starts with, in the dynamic-value legalization: its
 * `this`, which must be an Object ({@link iteratorHelper}), the checks of its arguments ({@link afterChecks}, a callback's
 * {@link overCallback}) and GetIteratorDirect ({@link direct}). The helpers: `dynamic-iterator-helpers.ts`,
 * `dynamic-lazy-helpers.ts`, `dynamic-iterator-buffers.ts`.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import {
  closeIterator,
  closingOnThrow,
  requireObject,
  selfIterator,
  type IteratorRecord,
} from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, operand, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER } from "./dynamic-value-types.js";

/** A helper's call: `what` names it in errors and slots, `iterator` is its `this`, an Object. */
export interface HelperCall extends BuiltinCall {
  readonly what: string;
  readonly iterator: IrValueId;
}
export type Helper = (b: ObjectStaticBuilders, call: HelperCall) => Arm;
/** Call(the helper's callback, undefined, « …`leading`, `value`, `count` ») into `answer`. */
export type Visit = (
  value: IrValueId,
  count: IrValueId,
  answer: IrValueId,
  leading?: readonly IrValueId[],
) => IrInstr[];

/** The {@link Visit} of `callback`; `absent` is the `undefined` it is called on. */
export const visitor =
  (b: ObjectStaticBuilders, instr: IrInstr, what: string, callback: IrValueId, absent: IrValueId): Visit =>
  (value, count, answer, leading = []) => {
    const boxed = b.fresh();
    return [
      b.intrinsic(instr, "js.number.box", [count], boxed),
      ...callbackCall(b, instr, what, callback, absent, [...leading, value, boxed], answer),
    ];
  };

/** GetIteratorDirect of the helper's iterator, then `consume` of its record. */
export function direct(
  b: ObjectStaticBuilders,
  { iterator }: HelperCall,
  consume: (record: IteratorRecord) => Arm,
): Arm {
  const { instrs, record } = selfIterator(b, iterator);
  return (r) => [...instrs, ...consume(record)(r)];
}

/**
 * What `convert` answers, of `type`, into `result`, over `slot`; what it throws closes the iterator, whose `next` is not
 * read.
 */
export function convertedArgument(
  b: ObjectStaticBuilders,
  { instr, what, iterator }: HelperCall,
  slot: number,
  type: IrType,
  convert: Arm,
  result: IrValueId,
): IrInstr[] {
  const converted = b.fresh();
  return [
    closingOnThrow(b, what, closeIterator(b, instr, what, iterator, "throw"), [
      ...convert(converted),
      writeSlot(slot, converted),
    ]),
    readSlot(slot, result, type),
  ];
}

/** A check of a helper's argument: where `cond` does not hold, the call is `error` of `message`. */
export interface ArgumentCheck {
  readonly instrs: IrInstr[];
  readonly cond: IrValueId;
  readonly error: typeof typeErrorAnswer;
  readonly message: string;
}

/** `then` where each of `checks` holds, in order; one that fails closes the iterator, whose `next` is not read. */
export const afterChecks = (
  b: ObjectStaticBuilders,
  { instr, what, iterator }: HelperCall,
  checks: readonly ArgumentCheck[],
  then: Arm,
): Arm =>
  checks.reduceRight<Arm>((next, { instrs, cond, error, message }) => {
    const failed: Arm = (r) => [
      ...closeIterator(b, instr, what, iterator, "throw"),
      ...error(b, instr, `${what} ${message}`, r),
    ];
    return (r) => [...instrs, b.branch(cond, next, failed, r, CARRIER)];
  }, then);

/** A helper whose first argument is a callback, which must be callable, then {@link direct}. */
export const overCallback =
  (
    consume: (
      b: ObjectStaticBuilders,
      call: HelperCall,
      visit: Visit,
      callback: IrValueId,
    ) => (record: IteratorRecord) => Arm,
  ): Helper =>
  (b, call) =>
  (r) => {
    const { instr, what } = call;
    const callback = operand(b, instr, call.args[0]);
    const isCallable = { error: typeErrorAnswer, message: "callback is not a function" };
    const absent = b.fresh();
    return [
      ...callback.instrs,
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...afterChecks(
        b,
        call,
        [{ ...b.callable(instr, callback.value), ...isCallable }],
        direct(b, call, consume(b, call, visitor(b, instr, what, callback.value, absent), callback.value)),
      )(r),
    ];
  };

/** `helper`, %IteratorPrototype%'s `name`, on `call`'s receiver, into `result`. */
export function iteratorHelper(
  b: ObjectStaticBuilders,
  name: string,
  helper: Helper,
  call: BuiltinCall,
  result: IrValueId,
): IrInstr[] {
  const what = `Iterator.prototype.${name}`;
  const iterator = b.fresh();
  return [
    ...requireObject(b, call.instr, call.receiver, `${what} called on non-object`, iterator),
    ...helper(b, { ...call, what, iterator })(result),
  ];
}
