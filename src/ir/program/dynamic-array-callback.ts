// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The Array.prototype methods that call a callback per present element (§23.1.3): forEach, every, (#7914) some,
 * filter, map, reduce and reduceRight. Each snapshots the length before IsCallable, then inspects each index's live
 * HasProperty, so a hole is skipped and a length shrunk mid-iteration leaves the later indices absent. They differ
 * only in what each call's answer feeds ({@link STEPS}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind, type ReceiverCall } from "./builtin-method-algorithms.js";
import { whereArgument } from "./dynamic-array-arguments.js";
import {
  STRING_ELEMENTS,
  arrayLikeReceiver,
  createDataProperty,
  indexElement,
  indexKey,
  lengthOfArrayLike,
  type IndexElement,
} from "./dynamic-array-like.js";
import { arraySpeciesCreate } from "./dynamic-array-species.js";
import { indexLoop, indexSearch, readSlot, writeSlot, type Direction } from "./dynamic-index-loop.js";
import { minusOne } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { dispatchedCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import {
  BOOLEAN,
  CARRIER,
  booleanConst,
  booleanOf,
  numberConst,
  numberOf,
  statementIf,
} from "./dynamic-value-types.js";

/** One method's iteration over `object` of `length` elements, once its callback is callable. */
interface Iteration {
  readonly b: ObjectStaticBuilders;
  readonly call: ReceiverCall;
  readonly object: IrValueId;
  readonly length: IrValueId;
  readonly callback: IrValueId;
}
type Step = (it: Iteration, result: IrValueId) => IrInstr[];
/** What a callback's answer at a present index feeds. */
type Feed = (value: IrValueId, index: IrValueId, answer: IrValueId) => IrInstr[];

/** §23.1.3 forEach, every, some, filter, map, reduce, reduceRight over an array-like `this`. */
export const arrayCallback =
  (method: keyof typeof STEPS) =>
  (b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId): IrInstr[] => {
    const { instr } = call;
    const callback = call.args[0];
    const invalid = (r: IrValueId) => typeErrorAnswer(b, instr, "Array callback is not callable", r);
    const iterate =
      (object: IrValueId): Arm =>
      (r) => {
        const length = b.fresh();
        const read = lengthOfArrayLike(b, instr, object, length);
        if (callback === undefined) return [...read.instrs, ...invalid(r)];
        const callable = b.holds(instr, callback, ["function"]);
        const it: Iteration = { b, call, object, length, callback };
        return [
          ...read.instrs,
          ...callable.instrs,
          b.branch(callable.cond, (s) => STEPS[method](it, s), invalid, r, CARRIER),
        ];
      };
    return arrayLikeReceiver(b, call, method, STRING_ELEMENTS, iterate, result);
  };

/** The Get of the present `element` at `index`, Call(callback, `receiver`, «...`leading`, value, index, O»), `feed`. */
function callAt(
  it: Iteration,
  receiver: IrValueId,
  leading: readonly IrValueId[],
  element: IndexElement,
  index: IrValueId,
  feed: Feed,
): IrInstr[] {
  const { b, call } = it;
  const [value, boxedIndex, answer] = [b.fresh(), b.fresh(), b.fresh()];
  const args = [...leading, value, boxedIndex, it.object];
  const reason = "Array callback requires the realm's function dispatcher";
  return [
    element.get(value),
    b.intrinsic(call.instr, "js.number.box", [index], boxedIndex),
    ...dispatchedCall(b, call.instr, it.callback, receiver, args, reason, answer),
    ...feed(value, index, answer),
  ];
}

/** thisArg into the value it answers: the call's second argument, else `undefined`. */
function thisArgument(it: Iteration) {
  const given = it.call.args[1];
  const value = given ?? it.b.fresh();
  return {
    value,
    instrs: given === undefined ? [it.b.intrinsic(it.call.instr, "js.value.undefined", [], value)] : [],
  };
}

/** forEach, filter and map: `feed` over each present index's answer, from 0. */
function eachAnswer(it: Iteration, feed: Feed): IrInstr[] {
  const thisArg = thisArgument(it);
  const zero = it.b.fresh();
  const visit = (index: IrValueId): IrInstr[] => {
    const element = indexElement(it.b, it.object, index);
    return [...element.has, statementIf(element.present, callAt(it, thisArg.value, [], element, index, feed))];
  };
  return [...thisArg.instrs, numberConst(0, zero), ...indexLoop(it.b, "callback index", zero, it.length, visit)];
}

/**
 * every and some: they stop at the first present element whose answer's ToBoolean is `stopsOn`, answering whether
 * none did (every) or one did (some).
 */
const searchStep =
  (stopsOn: boolean): Step =>
  (it, result) => {
    const { b, call } = it;
    const thisArg = thisArgument(it);
    const [zero, stopped, answer] = [b.fresh(), b.fresh(), b.fresh()];
    const decide =
      (out: IrValueId): Feed =>
      (_value, _index, called) => {
        if (stopsOn) return [b.intrinsic(call.instr, "js.value.to_boolean", [called], out)];
        const truth = b.fresh();
        return [
          b.intrinsic(call.instr, "js.value.to_boolean", [called], truth),
          { kind: "unary", op: "i32.eqz", rand: truth, result: out, resultType: BOOLEAN },
        ];
      };
    const stops = (index: IrValueId, r: IrValueId): IrInstr[] => {
      const element = indexElement(b, it.object, index);
      return [
        ...element.has,
        b.branch(
          element.present,
          (s) => callAt(it, thisArg.value, [], element, index, decide(s)),
          (s) => [booleanConst(false, s)],
          r,
          BOOLEAN,
        ),
      ];
    };
    return [
      ...thisArg.instrs,
      numberConst(0, zero),
      ...indexSearch(b, "callback index", zero, it.length, stops, stopped),
      booleanOf(stopsOn ? "f64.lt" : "f64.eq", stopped, it.length, answer),
      b.intrinsic(call.instr, "js.boolean.box", [answer], result),
    ];
  };

/** filter and map: ArraySpeciesCreate(O, `filter` ? 0 : len), which each answer feeds. */
const collectStep =
  (filter: boolean): Step =>
  (it, result) => {
    const { b, call } = it;
    const [isArray, zero] = [b.fresh(), b.fresh()];
    const selected =
      (next: number): Feed =>
      (value, _index, answer) => {
        const [truth, to, key, one, after] = Array.from({ length: 5 }, b.fresh);
        return [
          b.intrinsic(call.instr, "js.value.to_boolean", [answer], truth),
          statementIf(truth, [
            readSlot(next, to),
            ...indexKey(b, to, key),
            ...createDataProperty(b, result, key, value),
            numberConst(1, one),
            numberOf("f64.add", to, one, after),
            writeSlot(next, after),
          ]),
        ];
      };
    const mapped: Feed = (_value, index, answer) => {
      const key = b.fresh();
      return [...indexKey(b, index, key), ...createDataProperty(b, result, key, answer)];
    };
    // A selected value's index counts selections only: the holes and rejected elements before it do not count.
    const next = filter ? b.slot("filter index", { kind: "f64" }) : undefined;
    const [start, feed] = next === undefined ? [[], mapped] : [[writeSlot(next, zero)], selected(next)];
    return [
      numberConst(0, zero),
      ...arrayBrandOfKind(b, it.object, "object")(isArray),
      arraySpeciesCreate(b, call.instr, it.object, isArray, filter ? zero : it.length, result),
      ...start,
      ...eachAnswer(it, feed),
    ];
  };

/**
 * reduce and reduceRight (§23.1.3.24, .25): one loop in `direction`. Without an initial value, the first present
 * element seeds the accumulator in place of a call: the same HasProperty and Get, in the same order, as the spec's
 * separate search. No seed at the end (an empty array included) is the TypeError.
 */
const reduceStep =
  (direction: Direction): Step =>
  (it, result) => {
    const { b, call } = it;
    const [zero, last, noThis, initially, isSeeded] = Array.from({ length: 5 }, b.fresh);
    const accumulator = b.slot("reduce accumulator", { kind: "externref" });
    const seeded = b.slot("reduce seeded", { kind: "i32" });
    const accumulate: Feed = (_value, _index, answer) => [writeSlot(accumulator, answer)];
    const visit = (index: IrValueId): IrInstr[] => {
      const element = indexElement(b, it.object, index);
      const [value, called, previous, yes] = Array.from({ length: 4 }, b.fresh);
      return [
        ...element.has,
        statementIf(element.present, [
          readSlot(seeded, called, BOOLEAN),
          statementIf(
            called,
            [readSlot(accumulator, previous, CARRIER), ...callAt(it, noThis, [previous], element, index, accumulate)],
            [element.get(value), writeSlot(accumulator, value), booleanConst(true, yes), writeSlot(seeded, yes)],
          ),
        ]),
      ];
    };
    const seed =
      (initial: IrValueId): Arm =>
      (r) => [writeSlot(accumulator, initial), booleanConst(true, r)];
    // Down counts from len - 1 to 0, both included.
    const [start, end] = direction === "up" ? [zero, it.length] : [last, zero];
    return [
      numberConst(0, zero),
      ...(direction === "up" ? [] : minusOne(b, it.length, last)),
      b.intrinsic(call.instr, "js.value.undefined", [], noThis),
      ...whereArgument(b, call, 1, seed, (r) => [booleanConst(false, r)], initially, BOOLEAN),
      writeSlot(seeded, initially),
      ...indexLoop(b, "reduce index", start, end, visit, direction),
      readSlot(seeded, isSeeded, BOOLEAN),
      b.branch(
        isSeeded,
        (r) => [readSlot(accumulator, r, CARRIER)],
        (r) => typeErrorAnswer(b, call.instr, "Reduce of empty array with no initial value", r),
        result,
        CARRIER,
      ),
    ];
  };

const forEachStep: Step = (it, result) => [
  ...eachAnswer(it, () => []),
  it.b.intrinsic(it.call.instr, "js.value.undefined", [], result),
];

const STEPS = {
  forEach: forEachStep,
  every: searchStep(false),
  some: searchStep(true),
  filter: collectStep(true),
  map: collectStep(false),
  reduce: reduceStep("up"),
  reduceRight: reduceStep("down"),
} satisfies Record<string, Step>;
