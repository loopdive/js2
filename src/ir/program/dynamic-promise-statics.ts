// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8091) The statics of %Promise% (§27.2.4): `resolve`, `reject`, (#8420) `try` and the combinators `all`,
 * `allSettled`, (#8096) `any` and `race`, each over NewPromiseCapability of its `this`
 * (`dynamic-promise-capability.ts`), and the [[Call]] of the combinators' element functions.
 *
 * A combinator iterates its argument by `forEachIterated` (a default iterator's indices or, #8097, a program
 * iterator's protocol). GetPromiseResolve, GetIterator and every step run inside one IR `try` whose catch rejects the
 * capability (IfAbruptRejectPromise); a step's throw first closes the iterator (IteratorClose where [[Done]] is false),
 * one of `next` or of its answer does not.
 *
 * `all`, `allSettled` and `any` collect into a realm array (CreateDataProperty per element, so no setter of
 * %Array.prototype% runs), which is the result (`any`'s AggregateError's `errors`) once [[RemainingElements]] reaches
 * 0: no element function is still uncalled then, so none writes it afterwards. An element function is the anonymous
 * built-in's over its element record ({@link ELEMENT}), whose [[AlreadyCalled]] is a claim record
 * (`js.object.promise-claim`) and whose [[RemainingElements]] is the combinator's one counter record, `[count]`
 * (`js.object.promise-record-set`).
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import {
  NATIVE_PROMISE_STATICS,
  PROMISE_ABSTRACT_FUNCTIONS,
  PROMISE_STATE,
  type PromiseAbstractFunction,
} from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { createDataElement, emptyArray } from "./dynamic-array-like.js";
import { aggregateError } from "./dynamic-error-constructors.js";
import { forEachIterated } from "./dynamic-for-of.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callCapability, capabilityOf, invokeThen, newPromiseCapability } from "./dynamic-promise-capability.js";
import type { PromiseAlgorithm } from "./dynamic-promise.js";
import { promiseFunction, settlement } from "./dynamic-promise-jobs.js";
import {
  argumentOf,
  attempt,
  callbackCall,
  callSpliced,
  getNamed,
  operand,
  realmCall,
  typeErrorAnswer,
  vectorOf,
} from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";

type Algorithm = PromiseAlgorithm["algorithm"];
type Static = (typeof NATIVE_PROMISE_STATICS)[number];
type Combinator = Extract<Static, "all" | "allSettled" | "any" | "race">;

/** The elements of an element function's record. */
const ELEMENT = Object.freeze({ alreadyCalled: 0, index: 1, values: 2, capability: 3, remaining: 4 } as const);

/** The promise of `capability` into `result`, after `field` is called with `argument`. */
function settledCapability(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  capability: IrValueId,
  field: "resolve" | "reject",
  argument: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const promise = capabilityOf(b, capability, "promise");
  return [...callCapability(b, instr, capability, field, argument), ...promise.instrs, carried(promise.value, result)];
}

/**
 * PromiseResolve(C, x) (§27.2.4.7.1) into `result`: `x` itself where it is a promise whose `constructor` is C, else a
 * new promise of C's capability resolved with it.
 */
export function promiseResolve(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  ctor: IrValueId,
  x: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [state, none, isPromise, xCtor, same] = Array.from({ length: 5 }, b.fresh);
  const read = getNamed(b, x, "constructor", xCtor);
  const resolved: Arm = (r) => {
    const capability = b.fresh();
    return [
      ...newPromiseCapability(b, instr, ctor, capability),
      ...settledCapability(b, instr, capability, "resolve", x, r),
    ];
  };
  const promise: Arm = (r) => [
    ...read.instrs,
    read.get,
    b.intrinsic(instr, "js.value.strict_eq", [xCtor, ctor], same),
    b.branch(same, (s) => [carried(x, s)], resolved, r, CARRIER),
  ];
  return [
    realmCall("js.object.promise-state", [x], state),
    numberConst(PROMISE_STATE.none, none),
    { kind: "binary", op: "f64.ne", lhs: state, rhs: none, result: isPromise, resultType: BOOLEAN },
    b.branch(isPromise, promise, resolved, result, CARRIER),
  ];
}

/** §27.2.4.7 Promise.resolve(x): PromiseResolve of `this`, which is a TypeError where it is no object. */
const resolve: Algorithm = (b, { instr, receiver: ctor, args }, result) => {
  const x = operand(b, instr, args[0]);
  const object = holdsObject(b, instr, ctor);
  return [
    ...x.instrs,
    ...object.instrs,
    b.branch(
      object.cond,
      (r) => promiseResolve(b, instr, ctor, x.value, r),
      (r) => typeErrorAnswer(b, instr, "PromiseResolve called on non-object", r),
      result,
      CARRIER,
    ),
  ];
};

/** §27.2.4.6 Promise.reject(r): a new promise of `this`'s capability, rejected with `r`. */
const reject: Algorithm = (b, { instr, receiver, args }, result) => {
  const reason = operand(b, instr, args[0]);
  const capability = b.fresh();
  return [
    ...reason.instrs,
    ...newPromiseCapability(b, instr, receiver, capability),
    ...settledCapability(b, instr, capability, "reject", reason.value, result),
  ];
};

/**
 * (#8420) §27.2.4.8 Promise.try(callback, ...args): C's capability, resolved with what Call(callback, undefined, args)
 * returns or rejected with what it throws, its TypeError for a value that is not callable included. A throw of the
 * capability's own function reaches the caller.
 */
const tryCall: Algorithm = (b, { instr, receiver, args, argumentVector }, result) => {
  const callback = operand(b, instr, args[0]);
  const [capability, absent] = [b.fresh(), b.fresh()];
  const [resolve, reject, promise] = (["resolve", "reject", "promise"] as const).map((field) =>
    capabilityOf(b, capability, field),
  );
  const settle = settlement(b, instr, resolve!.value, reject!.value);
  const callable = b.holds(instr, callback.value, ["function"]);
  const call: Arm = (r) => {
    if (argumentVector === undefined)
      return callbackCall(b, instr, "Promise.try", callback.value, absent, args.slice(1), r);
    const none = b.fresh();
    return [
      { kind: "const", value: { kind: "null", ty: CARRIER }, result: none, resultType: CARRIER },
      ...callSpliced(b, callback.value, absent, argumentVector, 1, none, r),
    ];
  };
  const refused: Arm = (r) => typeErrorAnswer(b, instr, "Promise.try callback is not a function", r);
  return [
    ...callback.instrs,
    ...newPromiseCapability(b, instr, receiver, capability),
    ...resolve!.instrs,
    ...reject!.instrs,
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...callable.instrs,
    settle.completed((r) => [b.branch(callable.cond, call, refused, r, CARRIER)]),
    ...settle.call,
    ...promise!.instrs,
    carried(promise!.value, result),
  ];
};

/** The Number element `index` of a record, unboxed into `result`. */
function numberOf(b: ObjectStaticBuilders, instr: IrInstr, record: IrValueId, index: number, result: IrValueId) {
  const element = argumentOf(b, record, index);
  return [...element.instrs, b.intrinsic(instr, "js.number.unbox", [element.value], result)];
}

/** [[RemainingElements]] of the counter `remaining` moved by `delta`, the new count into the f64 `result`. */
function countRemaining(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  remaining: IrValueId,
  delta: number,
  result: IrValueId,
): IrInstr[] {
  const [count, step, boxed, first] = Array.from({ length: 4 }, b.fresh);
  return [
    ...numberOf(b, instr, remaining, 0, count),
    numberConst(delta, step),
    { kind: "binary", op: "f64.add", lhs: count, rhs: step, result, resultType: F64 },
    b.intrinsic(instr, "js.number.box", [result], boxed),
    numberConst(0, first),
    realmCall("js.object.promise-record-set", [remaining, first, boxed]),
  ];
}

/** What an element record and a collecting combinator share: the collected values, the capability and the counter. */
interface Collected {
  readonly values: IrValueId;
  readonly capability: IrValueId;
  readonly remaining: IrValueId;
}

/**
 * [[RemainingElements]] down by one; where that is 0, `done` of the `values` array: the capability resolved with it,
 * or (#8096) `any`'s AggregateError of it rejected (§27.2.4.3.1 step 8.d.iii, §27.2.4.3.2 step 10).
 */
function settleWhenDone(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { values, remaining }: Collected,
  done: (values: IrValueId) => IrInstr[],
): IrInstr[] {
  const [count, zero, finished] = Array.from({ length: 3 }, b.fresh);
  return [
    ...countRemaining(b, instr, remaining, -1, count),
    numberConst(0, zero),
    { kind: "binary", op: "f64.eq", lhs: count, rhs: zero, result: finished, resultType: BOOLEAN },
    statementIf(finished, done(values)),
  ];
}

/**
 * An argument of `then` in a combinator's step: the capability's own function, or an element function over the step's
 * element record (allSettled's with the `status` of its object and the key of its argument, §27.2.4.2.2-3).
 */
type Handler =
  | "resolve"
  | "reject"
  | {
      readonly kind: PromiseAbstractFunction;
      readonly settled?: readonly [status: string, key: string];
      /** (#8096) Its last call rejects with an AggregateError of the values instead of resolving with them. */
      readonly aggregate?: true;
    };
type ElementFunction = Exclude<Handler, string>;

const HANDLERS: Readonly<Record<Combinator, readonly Handler[]>> = {
  all: [{ kind: "allResolveElement" }, "reject"],
  allSettled: [
    { kind: "allSettledResolveElement", settled: ["fulfilled", "value"] },
    { kind: "allSettledRejectElement", settled: ["rejected", "reason"] },
  ],
  any: ["resolve", { kind: "anyRejectElement", aggregate: true }],
  race: ["resolve", "reject"],
};

/** The value of `handler` in a step: the capability's function, or a new element function over `record`. */
function handlerOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  handler: Handler,
  capability: IrValueId,
  record: IrValueId,
): { readonly value: IrValueId; readonly instrs: IrInstr[] } {
  if (typeof handler === "string") return capabilityOf(b, capability, handler);
  const fn = b.fresh();
  return { value: fn, instrs: promiseFunction(b, instr, handler.kind, [record], fn) };
}

/**
 * The element record of one step of PerformPromiseAll / AllSettled / (#8096) Any (§27.2.4.1.1, §27.2.4.2.1 steps
 * 4.d-k, §27.2.4.3.1 steps 8.d-k) into `record`: `undefined` appended at `index`, a fresh [[AlreadyCalled]],
 * [[RemainingElements]] up by one.
 */
function elementRecord(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  state: Collected,
  index: IrValueId,
  record: IrValueId,
): IrInstr[] {
  const [absent, alreadyCalled, boxed, count] = Array.from({ length: 4 }, b.fresh);
  return [
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...createDataElement(b, state.values, index, absent),
    ...vectorOf(b, [absent], alreadyCalled, 0),
    b.intrinsic(instr, "js.number.box", [index], boxed),
    ...vectorOf(b, [alreadyCalled, boxed, state.values, state.capability, state.remaining], record),
    ...countRemaining(b, instr, state.remaining, 1, count),
  ];
}

/**
 * §27.2.4.1 Promise.all, §27.2.4.2 Promise.allSettled, (#8096) §27.2.4.3 Promise.any and §27.2.4.5 Promise.race:
 * C's capability (its TypeError throws), then inside IfAbruptRejectPromise GetPromiseResolve(C) and each value's
 * Invoke(C.resolve(value), "then", …); `all` and `allSettled` resolve with their values once every element is
 * settled, `any` throws its AggregateError once every element is rejected.
 */
function combinator(name: Combinator): Algorithm {
  return (b, { instr, receiver: ctor, args }, result) => {
    const iterable = operand(b, instr, args[0]);
    const [capability, promiseResolve, values, one, boxed, remaining] = Array.from({ length: 6 }, b.fresh);
    const collecting = name !== "race";
    const read = getNamed(b, ctor, "resolve", promiseResolve);
    const callable = b.holds(instr, promiseResolve, ["function"]);
    const state = { values, capability, remaining };
    const done = (list: IrValueId): IrInstr[] => {
      if (name !== "any") return callCapability(b, instr, capability, "resolve", list);
      const error = b.fresh();
      return [...aggregateError(b, list, error), { kind: "throw", value: error, result: null, resultType: null }];
    };
    const step = (value: IrValueId, index: IrValueId): IrInstr[] => {
      const [next, record] = [b.fresh(), b.fresh()];
      const handlers = HANDLERS[name].map((handler) => handlerOf(b, instr, handler, capability, record));
      return [
        ...callbackCall(b, instr, `Promise.${name}`, promiseResolve, ctor, [value], next),
        ...(collecting ? elementRecord(b, instr, state, index, record) : []),
        ...handlers.flatMap(({ instrs }) => instrs),
        ...invokeThen(
          b,
          instr,
          `Promise.${name}`,
          next,
          handlers.map(({ value: fn }) => fn),
          b.fresh(),
        ),
      ];
    };
    const perform: Arm = (r) => [
      ...(collecting
        ? [
            ...emptyArray(b, values),
            numberConst(1, one),
            b.intrinsic(instr, "js.number.box", [one], boxed),
            ...vectorOf(b, [boxed], remaining),
          ]
        : []),
      ...forEachIterated(b, instr, iterable.value, `Promise.${name}`, step),
      ...(collecting ? settleWhenDone(b, instr, state, done) : []),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
    const promise = capabilityOf(b, capability, "promise");
    return [
      ...iterable.instrs,
      ...newPromiseCapability(b, instr, ctor, capability),
      attempt(
        b,
        `Promise.${name} error`,
        [
          ...read.instrs,
          read.get,
          ...callable.instrs,
          b.branch(
            callable.cond,
            perform,
            (r) => typeErrorAnswer(b, instr, "Promise resolve is not a function", r),
            b.fresh(),
            CARRIER,
          ),
        ],
        (error) => callCapability(b, instr, capability, "reject", error),
      ),
      ...promise.instrs,
      carried(promise.value, result),
    ];
  };
}

/** `{ status, [key]: x }`, an allSettled element's object (OrdinaryObjectCreate and two CreateDataProperty). */
function settledObject(
  b: ObjectStaticBuilders,
  [status, key]: readonly [string, string],
  x: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [word, statusText, statusKey, text, value, keyText, valueKey] = Array.from({ length: 7 }, b.fresh);
  return [
    realmCall("js.object.create-default", [], result),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    b.text("status", statusText),
    carried(statusText, statusKey),
    b.text(status, text),
    carried(text, value),
    realmCall("js.object.define-data", [result, statusKey, value, word]),
    b.text(key, keyText),
    carried(keyText, valueKey),
    realmCall("js.object.define-data", [result, valueKey, x, word]),
  ];
}

/**
 * The [[Call]] of an element function (§27.2.4.1.2, §27.2.4.2.2-3, (#8096) §27.2.4.3.2) on its record and its
 * argument `x`: once only, the element (`x`, or allSettled's object) stored at its index, then [[RemainingElements]]
 * down by one.
 */
function elementFunction({ settled, aggregate }: ElementFunction): Algorithm {
  return (b, { instr, args }, result) => {
    const [record, x] = args as [IrValueId, IrValueId];
    const alreadyCalled = argumentOf(b, record, ELEMENT.alreadyCalled);
    const values = argumentOf(b, record, ELEMENT.values);
    const capability = argumentOf(b, record, ELEMENT.capability);
    const remaining = argumentOf(b, record, ELEMENT.remaining);
    const [claimed, index, element] = Array.from({ length: 3 }, b.fresh);
    return [
      ...alreadyCalled.instrs,
      realmCall("js.object.promise-claim", [alreadyCalled.value], claimed),
      statementIf(claimed, [
        ...numberOf(b, instr, record, ELEMENT.index, index),
        ...values.instrs,
        ...capability.instrs,
        ...remaining.instrs,
        ...(settled ? settledObject(b, settled, x, element) : [carried(x, element)]),
        ...createDataElement(b, values.value, index, element),
        ...settleWhenDone(
          b,
          instr,
          { values: values.value, capability: capability.value, remaining: remaining.value },
          (list) => {
            if (!aggregate) return callCapability(b, instr, capability.value, "resolve", list);
            const error = b.fresh();
            return [...aggregateError(b, list, error), ...callCapability(b, instr, capability.value, "reject", error)];
          },
        ),
      ]),
      b.intrinsic(instr, "js.value.undefined", [], result),
    ];
  };
}

const STATIC_ALGORITHMS: Readonly<Record<Static, Algorithm>> = {
  all: combinator("all"),
  allSettled: combinator("allSettled"),
  any: combinator("any"),
  race: combinator("race"),
  reject,
  resolve,
  try: tryCall,
};

/** The statics' algorithms and the element functions'. */
export const PROMISE_STATIC_ALGORITHMS: readonly PromiseAlgorithm[] = [
  ...NATIVE_PROMISE_STATICS.map(
    (name): PromiseAlgorithm => ({
      id: realmMethodId("Promise", name),
      name,
      ...(name === "resolve" ? { realmCalls: true as const } : {}),
      algorithm: STATIC_ALGORITHMS[name],
    }),
  ),
  ...Object.values(HANDLERS)
    .flat()
    .filter((handler): handler is ElementFunction => typeof handler !== "string")
    .map(
      (handler): PromiseAlgorithm => ({
        id: PROMISE_ABSTRACT_FUNCTIONS[handler.kind].id,
        algorithm: elementFunction(handler),
      }),
    ),
];
