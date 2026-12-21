// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8358) What every iterator helper of %IteratorPrototype% (§27.1.4) starts with, in the dynamic-value legalization: its
 * `this`, which must be an Object ({@link iteratorHelper}), the check of its callback ({@link withCallback}) and
 * GetIteratorDirect ({@link direct}). The helpers: `dynamic-iterator-helpers.ts`, `dynamic-lazy-iterators.ts`.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { closeIterator, requireObject, selfIterator, type IteratorRecord } from "./dynamic-iterator-protocol.js";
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
 * A helper whose first argument is a callback, then {@link direct}: one that is not callable closes the iterator, whose
 * `next` is not read, and is the TypeError.
 */
export const withCallback =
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
    const { instr, what, iterator } = call;
    const callback = operand(b, instr, call.args[0]);
    const callable = b.holds(instr, callback.value, ["function"]);
    const absent = b.fresh();
    const invalid: Arm = (s) => [
      ...closeIterator(b, instr, what, iterator, "throw"),
      ...typeErrorAnswer(b, instr, `${what} callback is not a function`, s),
    ];
    return [
      ...callback.instrs,
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...callable.instrs,
      b.branch(
        callable.cond,
        direct(b, call, consume(b, call, visitor(b, instr, what, callback.value, absent), callback.value)),
        invalid,
        r,
        CARRIER,
      ),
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
