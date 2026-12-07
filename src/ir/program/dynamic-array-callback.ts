// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The Array.prototype methods that call a callback per present element (§23.1.3): forEach, every, (#7914) some,
 * filter, map, reduce and reduceRight. Each snapshots the length before IsCallable, then inspects each index's live
 * HasProperty, so a hole is skipped and a length shrunk mid-iteration leaves the later indices absent. They differ
 * only in what each call's answer feeds ({@link STEPS}).
 */
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ReceiverCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  createDataProperty,
  indexKey,
  lengthOfArrayLike,
  whereArgument,
  STRING_ELEMENTS,
} from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayObject } from "./dynamic-array-species.js";
import { indexLoop, indexSearch, readSlot, writeSlot, type Direction } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  booleanConst,
  booleanOf,
  numberConst,
  statementIf,
  numberOf,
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

/** HasProperty(O, ToString(`index`)) into `present`, and the Get of that key into a value. */
function element(it: Iteration, index: IrValueId) {
  const [key, present] = [it.b.fresh(), it.b.fresh()];
  return {
    has: [...indexKey(it.b, index, key), realmCall("js.object.has", [it.object, key], present)],
    present,
    get: (value: IrValueId) => realmCall("js.object.get", [it.object, key, it.object], value),
  };
}

/** Call(callback, `receiver`, «...`leading`, value, index, O») of the element at `index`, `feed` over its answer. */
function callAt(it: Iteration, receiver: IrValueId, leading: readonly IrValueId[], index: IrValueId, feed: Feed) {
  const { b, call } = it;
  const [value, boxedIndex, answer] = [b.fresh(), b.fresh(), b.fresh()];
  const args = [...leading, value, boxedIndex, it.object];
  const invoke: IrInstr[] = b.program.objects.functions
    ? [
        {
          kind: "call",
          target: irClosureMethodReference(args.length),
          args: [receiver, it.callback, ...args],
          result: answer,
          resultType: CARRIER,
        },
      ]
    : b.abort(call.instr, "Array callback requires the realm's function dispatcher", answer);
  return (get: (value: IrValueId) => IrInstr): IrInstr[] => [
    get(value),
    b.intrinsic(call.instr, "js.number.box", [index], boxedIndex),
    ...invoke,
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
    const at = element(it, index);
    return [...at.has, statementIf(at.present, callAt(it, thisArg.value, [], index, feed)(at.get))];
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
      const at = element(it, index);
      return [
        ...at.has,
        b.branch(
          at.present,
          (s) => callAt(it, thisArg.value, [], index, decide(s))(at.get),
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
      {
        kind: "binary",
        op: stopsOn ? "f64.lt" : "f64.eq",
        lhs: stopped,
        rhs: it.length,
        result: answer,
        resultType: BOOLEAN,
      },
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
    // filter defines its selected values at the next index of its own, from 0.
    const next = filter ? b.slot("filter index", { kind: "f64" }) : undefined;
    const [start, feed] = next === undefined ? [[], mapped] : [[writeSlot(next, zero)], selected(next)];
    return [
      numberConst(0, zero),
      ...isArrayObject(b, it.object, isArray),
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
    const [zero, one, last, noThis, initially, ended, isSeeded] = Array.from({ length: 7 }, b.fresh);
    const accumulator = b.slot("reduce accumulator", { kind: "externref" });
    const seeded = b.slot("reduce seeded", { kind: "f64" });
    const accumulate: Feed = (_value, _index, answer) => [writeSlot(accumulator, answer)];
    const visit = (index: IrValueId): IrInstr[] => {
      const at = element(it, index);
      const [value, flag, called, previous] = Array.from({ length: 4 }, b.fresh);
      return [
        ...at.has,
        statementIf(at.present, [
          readSlot(seeded, flag),
          booleanOf("f64.eq", flag, one, called),
          statementIf(
            called,
            [readSlot(accumulator, previous, CARRIER), ...callAt(it, noThis, [previous], index, accumulate)(at.get)],
            [at.get(value), writeSlot(accumulator, value), writeSlot(seeded, one)],
          ),
        ]),
      ];
    };
    const seed =
      (initial: IrValueId): Arm =>
      (r) => [writeSlot(accumulator, initial), numberConst(1, r)];
    // Down counts from len - 1 to 0, both included.
    const [start, end] = direction === "up" ? [zero, it.length] : [last, zero];
    const lastIndex: IrInstr[] = direction === "up" ? [] : [numberOf("f64.sub", it.length, one, last)];
    return [
      numberConst(0, zero),
      numberConst(1, one),
      ...lastIndex,
      b.intrinsic(call.instr, "js.value.undefined", [], noThis),
      ...whereArgument(b, call, 1, seed, (r) => [numberConst(0, r)], initially, F64),
      writeSlot(seeded, initially),
      ...indexLoop(b, "reduce index", start, end, visit, direction),
      readSlot(seeded, ended),
      booleanOf("f64.eq", ended, one, isSeeded),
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
