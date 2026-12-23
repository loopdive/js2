// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { appendAt, createDataElement, indexKey, STRING_ELEMENTS, type ElementsOf } from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayValue } from "./dynamic-array-species.js";
import {
  type Direction,
  DOWN,
  INDEX,
  ascending,
  descending,
  indexLoop,
  indexSearch,
  readSlot,
  UP,
  VALUE,
  writeSlot,
} from "./dynamic-index-loop.js";
import { objectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";

/**
 * §23.1.3.15 / §23.1.3.6 / §23.1.3.8, and (#8070) §23.2.3.15 / §23.2.3.9 over `elementsOf`. Snapshot length before
 * checking IsCallable, then inspect each live property; filter and (#8100) map (§23.1.3.21) create their result
 * (ArraySpeciesCreate) after the check and before the first visit. Both take only `arrayLikeElements`: a TypedArray's
 * creates its result by TypedArraySpeciesCreate instead. (#8098) some, find and findIndex (§23.1.3.29,
 * §23.1.3.9-10), (#8562) findLast and findLastIndex (§23.1.3.11-12), which %TypedArray.prototype% shares, and
 * {@link callbackMethod} for a TypedArray's own `iteration` (map, filter).
 */
export const arrayCallback = (method: Method, elementsOf: ElementsOf) =>
  callbackMethod(method, METHODS[method], elementsOf);

/**
 * The callback method `method`: its receiver step, the length read once, IsCallable of the callback, then
 * `iteration`, whose visits call it with the call's second argument as `this`.
 */
export const callbackMethod = (method: string, iteration: Iteration, elementsOf: ElementsOf) =>
  withCallback(
    method,
    elementsOf,
    (b, call, object, callback, length, dense) => (r) =>
      iteration(b, call.instr, visitor(b, call.instr, object, callback, call.args[1], dense), length, r),
  );

/**
 * The steps every callback method takes before its visits: the receiver step of `elementsOf`, its length read once
 * into `length`, then `then` (told whether the elements are `dense`) where the first argument is callable, else the
 * TypeError.
 */
export const withCallback =
  (
    method: string,
    elementsOf: ElementsOf,
    then: (
      b: ObjectStaticBuilders,
      call: BuiltinCall,
      object: IrValueId,
      callback: IrValueId,
      length: IrValueId,
      dense: boolean,
    ) => Arm,
  ) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const {
      instr,
      args: [callback],
    } = call;
    const elements = elementsOf(b, call, method);
    const invalid = (r: IrValueId) => typeErrorAnswer(b, instr, "Array callback is not callable", r);
    const iterate =
      (object: IrValueId) =>
      (r: IrValueId): IrInstr[] => {
        const length = b.fresh();
        const read = elements.length(object, length);
        if (callback === undefined) return [...read, ...invalid(r)];
        const callable = b.holds(instr, callback, ["function"]);
        return [
          ...read,
          ...callable.instrs,
          b.branch(
            callable.cond,
            then(b, call, object, callback, length, elements.dense === true),
            invalid,
            r,
            CARRIER,
          ),
        ];
      };
    return elements.receive(iterate, result, STRING_ELEMENTS);
  };

/** The visit of one index: Has (true for `dense` elements), then for a present element Get and the callback's call. */
export interface Visitor {
  readonly object: IrValueId;
  readonly zero: IrValueId;
  /** Its definitions (`zero`, the callback's `this`), which every iteration emits before its loop. */
  readonly start: IrInstr[];
  /** ToString(`index`) into `key`, then Has(object, `key`) into `has`. */
  present(index: IrValueId, key: IrValueId, has: IrValueId): IrInstr[];
  /**
   * Get(object, `key`) into `value`, then the callback's call with it, its answer into `answer`; (#8100) `leading`
   * arguments go first (reduce's accumulator).
   */
  call(
    index: IrValueId,
    key: IrValueId,
    value: IrValueId,
    answer: IrValueId,
    leading?: readonly IrValueId[],
  ): IrInstr[];
  /** {@link call}, then ToBoolean of its answer into `truth`. */
  apply(index: IrValueId, key: IrValueId, value: IrValueId, truth?: IrValueId): IrInstr[];
}

export function visitor(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  callback: IrValueId,
  thisArg: IrValueId | undefined,
  dense: boolean,
): Visitor {
  const zero = b.fresh();
  const receiver = thisArg ?? b.fresh();
  const call: Visitor["call"] = (index, key, value, answer, leading = []) => {
    const boxedIndex = b.fresh();
    const args = [...leading, value, boxedIndex, object];
    return [
      objectOperation(b, "get", [object, key, object], value),
      b.intrinsic(instr, "js.number.box", [index], boxedIndex),
      ...callbackCall(b, instr, "Array", callback, receiver, args, answer),
    ];
  };
  return {
    object,
    zero,
    start: [
      numberConst(0, zero),
      ...(thisArg === undefined ? [b.intrinsic(instr, "js.value.undefined", [], receiver)] : []),
    ],
    present: (index, key, has) => [
      ...indexKey(b, index, key),
      dense ? booleanConst(true, has) : objectOperation(b, "has", [object, key], has),
    ],
    call,
    apply: (index, key, value, truth) => {
      const answer = b.fresh();
      return [
        ...call(index, key, value, answer),
        ...(truth === undefined ? [] : [b.intrinsic(instr, "js.value.to_boolean", [answer], truth)]),
      ];
    },
  };
}

/** A callback method's visits of the `length` elements of `v.object`, into `result`. */
export type Iteration = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  v: Visitor,
  length: IrValueId,
  result: IrValueId,
) => IrInstr[];

const forEach: Iteration = (b, instr, v, length, result) => [
  ...v.start,
  ...indexLoop(b, "forEach index", v.zero, length, (index) => {
    const [key, has, value] = [b.fresh(), b.fresh(), b.fresh()];
    return [...v.present(index, key, has), statementIf(has, v.apply(index, key, value))];
  }),
  b.intrinsic(instr, "js.value.undefined", [], result),
];

/**
 * The first index whose element is present and whose callback's answer is `stopsOn` under ToBoolean, else `length`,
 * into `stopped`: every stops at a falsy answer, some at a truthy one. A hole cannot stop either.
 */
function presentSearch(
  b: ObjectStaticBuilders,
  v: Visitor,
  length: IrValueId,
  name: string,
  stopsOn: boolean,
  stopped: IrValueId,
): IrInstr[] {
  const stops = (index: IrValueId, stop: IrValueId): IrInstr[] => {
    const [key, has] = [b.fresh(), b.fresh()];
    const call = (r: IrValueId): IrInstr[] => {
      const [value, truth] = [b.fresh(), b.fresh()];
      if (stopsOn) return v.apply(index, key, value, r);
      return [
        ...v.apply(index, key, value, truth),
        { kind: "unary", op: "i32.eqz", rand: truth, result: r, resultType: BOOLEAN },
      ];
    };
    return [...v.present(index, key, has), b.branch(has, call, (r) => [booleanConst(false, r)], stop, BOOLEAN)];
  };
  return [...v.start, ...indexSearch(b, name, v.zero, length, stops, stopped)];
}

/** Every answers whether no present element stopped its search. */
const every: Iteration = (b, instr, v, length, result) => {
  const [stopped, all] = [b.fresh(), b.fresh()];
  return [
    ...presentSearch(b, v, length, "every index", false, stopped),
    { kind: "binary", op: "f64.eq", lhs: stopped, rhs: length, result: all, resultType: BOOLEAN },
    b.intrinsic(instr, "js.boolean.box", [all], result),
  ];
};

/** (#8098) Some answers whether a present element stopped its search. */
const some: Iteration = (b, instr, v, length, result) => {
  const [stopped, any] = [b.fresh(), b.fresh()];
  return [
    ...presentSearch(b, v, length, "some index", true, stopped),
    { kind: "binary", op: "f64.lt", lhs: stopped, rhs: length, result: any, resultType: BOOLEAN },
    b.intrinsic(instr, "js.boolean.box", [any], result),
  ];
};

/** What FindViaPredicate (§23.1.3.12.1) answers for the element `value` at `index` where one is found, else for none. */
interface Finding {
  readonly found: (b: ObjectStaticBuilders, instr: IrInstr, index: IrValueId, value: IrValueId) => Arm;
  readonly missing: (b: ObjectStaticBuilders, instr: IrInstr) => Arm;
}

/** find's and findLast's answer: the element, or `undefined`. */
const ELEMENT: Finding = {
  found: (_b, _instr, _index, value) => (r) => [carried(value, r)],
  missing: (b, instr) => (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
};

/** findIndex's and findLastIndex's answer: the index, or -1. */
const POSITION: Finding = {
  found: (b, instr, index) => boxed(b, instr, index),
  missing: (b, instr) => (r) => {
    const minusOne = b.fresh();
    return [numberConst(-1, minusOne), ...boxed(b, instr, minusOne)(r)];
  },
};

/**
 * (#8098) FindViaPredicate (§23.1.3.12.1): the method `name` visits every index in `direction`, a hole as `undefined`
 * (no HasProperty), up to the first whose callback's answer is truthy; the value is the one that visit read.
 */
const finding =
  (name: string, direction: Direction, { found, missing }: Finding): Iteration =>
  (b, instr, v, length, result) => {
    const kept = b.slot(`${name} value`, VALUE);
    const [stopped, hit, value] = [b.fresh(), b.fresh(), b.fresh()];
    const range = direction === UP ? ascending(v.zero, length) : descending(b, length);
    const truthy = (index: IrValueId, truth: IrValueId): IrInstr[] => {
      const [key, element] = [b.fresh(), b.fresh()];
      return [...indexKey(b, index, key), ...v.apply(index, key, element, truth), writeSlot(kept, element)];
    };
    return [
      ...v.start,
      ...range.instrs,
      ...indexSearch(b, `${name} index`, range.first, range.end, truthy, stopped, direction),
      { kind: "binary", op: direction.within, lhs: stopped, rhs: range.end, result: hit, resultType: BOOLEAN },
      b.branch(
        hit,
        (r) => [readSlot(kept, value, CARRIER), ...found(b, instr, stopped, value)(r)],
        missing(b, instr),
        result,
        CARRIER,
      ),
    ];
  };

const boxed =
  (b: ObjectStaticBuilders, instr: IrInstr, number: IrValueId): Arm =>
  (r) => [b.intrinsic(instr, "js.number.box", [number], r)];

/**
 * filter's selection: each present element whose callback's answer is truthy, defined at the next index of `target`
 * (CreateDataPropertyOrThrow), after `v.start`; `next`, the slot of the next index, ends at their count.
 */
export function selectInto(b: ObjectStaticBuilders, v: Visitor, length: IrValueId, target: IrValueId) {
  const next = b.slot("filter result index", INDEX);
  const instrs: IrInstr[] = [
    writeSlot(next, v.zero),
    ...indexLoop(b, "filter index", v.zero, length, (index) => {
      const [key, has, value, selected] = Array.from({ length: 4 }, b.fresh);
      return [
        ...v.present(index, key, has),
        statementIf(has, [
          ...v.apply(index, key, value, selected),
          statementIf(selected, appendAt(b, next, target, value)),
        ]),
      ];
    }),
  ];
  return { instrs, next };
}

/** Filter's result is ArraySpeciesCreate's, before the first visit. */
const filter: Iteration = (b, instr, v, length, result) => {
  const isArray = b.fresh();
  return [
    ...v.start,
    ...isArrayValue(b, instr, v.object, isArray),
    arraySpeciesCreate(b, instr, v.object, isArray, v.zero, result),
    ...selectInto(b, v, length, result).instrs,
  ];
};

/**
 * Map's result is ArraySpeciesCreate(O, len)'s, before the first visit; each present element's mapped value is defined
 * at its own index, so a hole stays one.
 */
const map: Iteration = (b, instr, v, length, result) => {
  const isArray = b.fresh();
  return [
    ...v.start,
    ...isArrayValue(b, instr, v.object, isArray),
    arraySpeciesCreate(b, instr, v.object, isArray, length, result),
    ...indexLoop(b, "map index", v.zero, length, (index) => {
      const [key, has, value, mapped] = Array.from({ length: 4 }, b.fresh);
      return [
        ...v.present(index, key, has),
        statementIf(has, [...v.call(index, key, value, mapped), ...createDataElement(b, result, index, mapped)]),
      ];
    }),
  ];
};

const METHODS = {
  forEach,
  every,
  filter,
  map,
  some,
  find: finding("find", UP, ELEMENT),
  findIndex: finding("findIndex", UP, POSITION),
  findLast: finding("findLast", DOWN, ELEMENT),
  findLastIndex: finding("findLastIndex", DOWN, POSITION),
} as const;
type Method = keyof typeof METHODS;
