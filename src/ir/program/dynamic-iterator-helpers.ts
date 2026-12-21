// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8358) The iterator helpers that consume their iterator before they answer (§27.1.4: `every`, `find`, `forEach`,
 * `reduce`, `some`, `toArray`) in the dynamic-value legalization, over the iterator protocol
 * (`dynamic-iterator-protocol.ts`). A helper's iterator is its `this`, which must be an Object
 * ({@link iteratorHelper}); its record is read (GetIteratorDirect) after its argument is checked.
 */
import type { EagerIteratorHelper } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { createDataElement, emptyArray } from "./dynamic-array-like.js";
import { readSlot, VALUE, writeSlot } from "./dynamic-index-loop.js";
import {
  closeIterator,
  forEachIteratorValue,
  requireObject,
  selfIterator,
  type IteratorRecord,
} from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, operand, passedArgument, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst, carried, statementIf } from "./dynamic-value-types.js";

const FLAG = { kind: "i32" } as const;

/** A helper's call: `what` names it in errors and slots, `iterator` is its `this`, an Object. */
interface HelperCall extends BuiltinCall {
  readonly what: string;
  readonly iterator: IrValueId;
}
type Helper = (b: ObjectStaticBuilders, call: HelperCall) => Arm;
/** Call(the helper's callback, undefined, « …`leading`, `value`, `count` ») into `answer`. */
type Visit = (value: IrValueId, count: IrValueId, answer: IrValueId, leading?: readonly IrValueId[]) => IrInstr[];

/** GetIteratorDirect of the helper's iterator, then `consume` of its record. */
function direct(b: ObjectStaticBuilders, { iterator }: HelperCall, consume: (record: IteratorRecord) => Arm): Arm {
  const { instrs, record } = selfIterator(b, iterator);
  return (r) => [...instrs, ...consume(record)(r)];
}

/**
 * A helper whose first argument is a callback, then {@link direct}: one that is not callable closes the iterator, whose
 * `next` is not read, and is the TypeError.
 */
const withCallback =
  (consume: (b: ObjectStaticBuilders, call: HelperCall, visit: Visit) => (record: IteratorRecord) => Arm): Helper =>
  (b, call) =>
  (r) => {
    const { instr, what, iterator } = call;
    const callback = operand(b, instr, call.args[0]);
    const callable = b.holds(instr, callback.value, ["function"]);
    const absent = b.fresh();
    const visit: Visit = (value, count, answer, leading = []) => {
      const boxed = b.fresh();
      return [
        b.intrinsic(instr, "js.number.box", [count], boxed),
        ...callbackCall(b, instr, what, callback.value, absent, [...leading, value, boxed], answer),
      ];
    };
    const invalid: Arm = (s) => [
      ...closeIterator(b, instr, what, iterator, "throw"),
      ...typeErrorAnswer(b, instr, `${what} callback is not a function`, s),
    ];
    return [
      ...callback.instrs,
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...callable.instrs,
      b.branch(callable.cond, direct(b, call, consume(b, call, visit)), invalid, r, CARRIER),
    ];
  };

/**
 * `every`, `find` and `some`: the first value whose callback's answer is `stopsOn` under ToBoolean closes the iterator
 * and answers `found` of it; none answers `missed`.
 */
const search = (
  stopsOn: boolean,
  found: (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId) => Arm,
  missed: (b: ObjectStaticBuilders, instr: IrInstr) => Arm,
): Helper =>
  withCallback((b, { instr, what }, visit) => (record) => (r) => {
    const [stopped, answered] = [b.slot(`${what} stopped`, FLAG), b.slot(`${what} answer`, VALUE)];
    const [absent, closes] = [b.fresh(), b.fresh()];
    const step = (value: IrValueId, count: IrValueId): IrInstr[] => {
      const [answer, truth, stop, picked] = Array.from({ length: 4 }, b.fresh);
      const stops = [...found(b, instr, value)(picked), writeSlot(answered, picked), writeSlot(stopped, stop)];
      return [
        ...visit(value, count, answer),
        b.intrinsic(instr, "js.value.to_boolean", [answer], truth),
        booleanConst(true, stop),
        statementIf(truth, stopsOn ? stops : [], stopsOn ? [] : stops),
      ];
    };
    return [
      ...missed(b, instr)(absent),
      writeSlot(answered, absent),
      ...forEachIteratorValue(b, instr, what, record, step, stopped),
      readSlot(stopped, closes, BOOLEAN),
      statementIf(closes, closeIterator(b, instr, what, record.iterator, "normal")),
      readSlot(answered, r, CARRIER),
    ];
  });

/** The Boolean `value`, a search's answer. */
const answers =
  (value: boolean) =>
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (r) => {
    const flag = b.fresh();
    return [booleanConst(value, flag), b.intrinsic(instr, "js.boolean.box", [flag], r)];
  };
const undefinedAnswer =
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];

const forEach = withCallback((b, { instr, what }, visit) => (record) => (r) => [
  ...forEachIteratorValue(b, instr, what, record, (value, count) => visit(value, count, b.fresh())),
  ...undefinedAnswer(b, instr)(r),
]);

/** The accumulator starts as the initial value where the call passes one, else as the first value: none is the TypeError. */
const reduce = withCallback((b, call, visit) => (record) => (r) => {
  const { instr, what } = call;
  const [seeded, accumulator] = [b.slot(`${what} seeded`, FLAG), b.slot(`${what} accumulator`, VALUE)];
  const [passed, holds] = [b.fresh(), b.fresh()];
  const initial = passedArgument(b, call, 1, passed);
  const step = (value: IrValueId, count: IrValueId): IrInstr[] => {
    const [later, first, previous, answer] = Array.from({ length: 4 }, b.fresh);
    return [
      readSlot(seeded, later, BOOLEAN),
      statementIf(
        later,
        [
          readSlot(accumulator, previous, CARRIER),
          ...visit(value, count, answer, [previous]),
          writeSlot(accumulator, answer),
        ],
        [writeSlot(accumulator, value), booleanConst(true, first), writeSlot(seeded, first)],
      ),
    ];
  };
  return [
    ...initial.instrs,
    writeSlot(seeded, passed),
    writeSlot(accumulator, initial.value),
    ...forEachIteratorValue(b, instr, what, record, step),
    readSlot(seeded, holds, BOOLEAN),
    b.branch(
      holds,
      (s) => [readSlot(accumulator, s, CARRIER)],
      (s) => typeErrorAnswer(b, instr, `${what} of an empty iterator with no initial value`, s),
      r,
      CARRIER,
    ),
  ];
});

const toArray: Helper = (b, call) =>
  direct(b, call, (record) => (r) => [
    ...emptyArray(b, r),
    ...forEachIteratorValue(b, call.instr, call.what, record, (value, count) => createDataElement(b, r, count, value)),
  ]);

const HELPERS: Readonly<Record<EagerIteratorHelper, Helper>> = {
  every: search(false, answers(false), answers(true)),
  find: search(true, (_b, _instr, value) => (r) => [carried(value, r)], undefinedAnswer),
  forEach,
  reduce,
  some: search(true, answers(true), answers(false)),
  toArray,
};

/** The helper `name` of %IteratorPrototype% on `call`'s receiver, into `result`. */
export function iteratorHelper(
  b: ObjectStaticBuilders,
  name: EagerIteratorHelper,
  call: BuiltinCall,
  result: IrValueId,
): IrInstr[] {
  const what = `Iterator.prototype.${name}`;
  const iterator = b.fresh();
  return [
    ...requireObject(b, call.instr, call.receiver, `${what} called on non-object`, iterator),
    ...HELPERS[name](b, { ...call, what, iterator })(result),
  ];
}
