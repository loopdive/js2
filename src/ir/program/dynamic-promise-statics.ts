// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8091) The statics of %Promise% (§27.2.4): `resolve`, `reject` and the combinators `all`, `allSettled` and `race`,
 * each over NewPromiseCapability of its `this` (`dynamic-promise-capability.ts`), and the [[Call]] of the combinators'
 * element functions.
 *
 * A combinator iterates its argument as the realm iterates a for-of (`forEachIterated`): an iterable other than a
 * realm array with its default iterator is the run-time abort. GetPromiseResolve, GetIterator and every step run inside
 * one IR `try` whose catch rejects the capability (IfAbruptRejectPromise); an array iterator has no `return`, so its
 * IteratorClose does nothing.
 *
 * `all` and `allSettled` collect into a realm array (CreateDataProperty per element, so no setter of
 * %Array.prototype% runs), which is the result once [[RemainingElements]] reaches 0: no element function is still
 * uncalled then, so none writes it afterwards. An element function is the anonymous built-in's over its element record
 * ({@link ELEMENT}), whose [[AlreadyCalled]] is a claim record (`js.object.promise-claim`) and whose
 * [[RemainingElements]] is the combinator's one counter record, `[count]` (`js.object.promise-record-set`).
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
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { indexKey } from "./dynamic-array-like.js";
import { forEachIterated } from "./dynamic-for-of.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callCapability, capabilityOf, invokeThen, newPromiseCapability } from "./dynamic-promise-capability.js";
import { promiseFunction } from "./dynamic-promise-jobs.js";
import {
  argumentOf,
  attempt,
  callbackCall,
  getNamed,
  operand,
  realmCall,
  typeErrorAnswer,
  vectorOf,
} from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];
type Static = (typeof NATIVE_PROMISE_STATICS)[number];
type Combinator = Extract<Static, "all" | "allSettled" | "race">;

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
 * §27.2.4.7 Promise.resolve(x) and PromiseResolve(C, x) (§27.2.4.7.1): `x` itself where it is a promise whose
 * `constructor` is C, else a new promise of C's capability resolved with it.
 */
const resolve: Algorithm = (b, { instr, receiver: ctor, args }, result) => {
  const x = operand(b, instr, args[0]);
  const object = holdsObject(b, instr, ctor);
  const [state, none, isPromise, xCtor, same] = Array.from({ length: 5 }, b.fresh);
  const read = getNamed(b, x.value, "constructor", xCtor);
  const resolved: Arm = (r) => {
    const capability = b.fresh();
    return [
      ...newPromiseCapability(b, instr, ctor, capability),
      ...settledCapability(b, instr, capability, "resolve", x.value, r),
    ];
  };
  const promise: Arm = (r) => [
    ...read.instrs,
    read.get,
    b.intrinsic(instr, "js.value.strict_eq", [xCtor, ctor], same),
    b.branch(same, (s) => [carried(x.value, s)], resolved, r, CARRIER),
  ];
  const promiseResolve: Arm = (r) => [
    realmCall("js.object.promise-state", [x.value], state),
    numberConst(PROMISE_STATE.none, none),
    { kind: "binary", op: "f64.ne", lhs: state, rhs: none, result: isPromise, resultType: BOOLEAN },
    b.branch(isPromise, promise, resolved, r, CARRIER),
  ];
  return [
    ...x.instrs,
    ...object.instrs,
    b.branch(
      object.cond,
      promiseResolve,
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

/** [[RemainingElements]] down by one; where that is 0, the capability resolved with the `values` array. */
function resolveWhenDone(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  remaining: IrValueId,
  values: IrValueId,
  capability: IrValueId,
): IrInstr[] {
  const [count, zero, done] = Array.from({ length: 3 }, b.fresh);
  return [
    ...countRemaining(b, instr, remaining, -1, count),
    numberConst(0, zero),
    { kind: "binary", op: "f64.eq", lhs: count, rhs: zero, result: done, resultType: BOOLEAN },
    statementIf(done, callCapability(b, instr, capability, "resolve", values)),
  ];
}

/** CreateDataProperty(`values`, ToString(the f64 `index`), `value`). */
function defineElement(b: ObjectStaticBuilders, values: IrValueId, index: IrValueId, value: IrValueId): IrInstr[] {
  const [key, word] = [b.fresh(), b.fresh()];
  return [
    ...indexKey(b, index, key),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    realmCall("js.object.define-data", [values, key, value, word]),
  ];
}

/** The element functions each combinator passes to `then` (the capability's `reject` where it names one). */
const ELEMENT_FUNCTIONS: Readonly<Record<Exclude<Combinator, "race">, readonly PromiseAbstractFunction[]>> = {
  all: ["allResolveElement"],
  allSettled: ["allSettledResolveElement", "allSettledRejectElement"],
};

/**
 * One step of PerformPromiseAll / AllSettled (§27.2.4.1.1, §27.2.4.2.1 steps 4.d-k): `undefined` appended at `index`,
 * the element functions over a fresh element record, [[RemainingElements]] up by one; into `handlers`, the arguments
 * of `then`.
 */
function elementHandlers(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  combinator: Exclude<Combinator, "race">,
  state: { readonly values: IrValueId; readonly capability: IrValueId; readonly remaining: IrValueId },
  index: IrValueId,
): { readonly instrs: IrInstr[]; readonly handlers: readonly IrValueId[] } {
  const [absent, alreadyCalled, boxed, record, count] = Array.from({ length: 5 }, b.fresh);
  const functions = ELEMENT_FUNCTIONS[combinator].map((kind) => ({ kind, fn: b.fresh() }));
  const reject = capabilityOf(b, state.capability, "reject");
  const handlers = functions.map(({ fn }) => fn);
  return {
    handlers: handlers.length === 1 ? [handlers[0]!, reject.value] : handlers,
    instrs: [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...defineElement(b, state.values, index, absent),
      ...vectorOf(b, [absent], alreadyCalled, 0),
      b.intrinsic(instr, "js.number.box", [index], boxed),
      ...vectorOf(b, [alreadyCalled, boxed, state.values, state.capability, state.remaining], record),
      ...functions.flatMap(({ kind, fn }) => promiseFunction(b, instr, kind, [record], fn)),
      ...countRemaining(b, instr, state.remaining, 1, count),
      ...reject.instrs,
    ],
  };
}

/**
 * §27.2.4.1 Promise.all, §27.2.4.2 Promise.allSettled and §27.2.4.5 Promise.race: C's capability (its TypeError
 * throws), then inside IfAbruptRejectPromise GetPromiseResolve(C) and each value's Invoke(C.resolve(value), "then", …);
 * `all` and `allSettled` resolve with their values once every element is settled.
 */
function combinator(name: Combinator): Algorithm {
  return (b, { instr, receiver: ctor, args }, result) => {
    const iterable = operand(b, instr, args[0]);
    const [capability, promiseResolve, values, empty, one, boxed, remaining] = Array.from({ length: 7 }, b.fresh);
    const read = getNamed(b, ctor, "resolve", promiseResolve);
    const callable = b.holds(instr, promiseResolve, ["function"]);
    const capabilityFn = (field: "resolve" | "reject") => capabilityOf(b, capability, field);
    const state = { values, capability, remaining };
    const step = (value: IrValueId, index: IrValueId): IrInstr[] => {
      const next = b.fresh();
      const [onFulfilled, onRejected] = [capabilityFn("resolve"), capabilityFn("reject")];
      const element =
        name === "race"
          ? { instrs: [...onFulfilled.instrs, ...onRejected.instrs], handlers: [onFulfilled.value, onRejected.value] }
          : elementHandlers(b, instr, name, state, index);
      return [
        ...callbackCall(b, instr, `Promise.${name}`, promiseResolve, ctor, [value], next),
        ...element.instrs,
        ...invokeThen(b, instr, `Promise.${name}`, next, element.handlers, b.fresh()),
      ];
    };
    const collecting = name !== "race";
    const perform: Arm = (r) => [
      ...(collecting
        ? [
            numberConst(0, empty),
            realmCall("js.object.create-array", [empty], values),
            numberConst(1, one),
            b.intrinsic(instr, "js.number.box", [one], boxed),
            ...vectorOf(b, [boxed], remaining),
          ]
        : []),
      ...forEachIterated(b, instr, iterable.value, `Promise.${name}`, step),
      ...(collecting ? resolveWhenDone(b, instr, remaining, values, capability) : []),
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

/** The `status` of an allSettled element function's object, and the key of its argument (§27.2.4.2.2-3). */
const SETTLED: Partial<Record<PromiseAbstractFunction, readonly [status: string, key: string]>> = {
  allSettledResolveElement: ["fulfilled", "value"],
  allSettledRejectElement: ["rejected", "reason"],
};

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
 * The [[Call]] of an element function (§27.2.4.1.2, §27.2.4.2.2-3) on its record and its argument `x`: once only, the
 * element (`x`, or allSettled's object) stored at its index, then [[RemainingElements]] down by one.
 */
function elementFunction(kind: PromiseAbstractFunction): Algorithm {
  const settled = SETTLED[kind];
  return (b, { instr, args }, result) => {
    const [record, x] = args as [IrValueId, IrValueId];
    const [alreadyCalled, values, capability, remaining] = (
      ["alreadyCalled", "values", "capability", "remaining"] as const
    ).map((field) => argumentOf(b, record, ELEMENT[field]));
    const [claimed, index, element] = Array.from({ length: 3 }, b.fresh);
    return [
      ...alreadyCalled!.instrs,
      realmCall("js.object.promise-claim", [alreadyCalled!.value], claimed),
      statementIf(claimed, [
        ...numberOf(b, instr, record, ELEMENT.index, index),
        ...values!.instrs,
        ...capability!.instrs,
        ...remaining!.instrs,
        ...(settled ? settledObject(b, settled, x, element) : [carried(x, element)]),
        ...defineElement(b, values!.value, index, element),
        ...resolveWhenDone(b, instr, remaining!.value, values!.value, capability!.value),
      ]),
      b.intrinsic(instr, "js.value.undefined", [], result),
    ];
  };
}

/** A Promise algorithm, by the member a call reads it under (none for an anonymous built-in). */
export interface PromiseAlgorithm {
  readonly id: string;
  readonly name?: string;
  /** The realm calls it through a value (`BuiltinRung.realmCalls`): a job calls `then`, a combinator `resolve`. */
  readonly realmCalls?: true;
  readonly algorithm: Algorithm;
}

const STATIC_ALGORITHMS: Readonly<Record<Static, Algorithm>> = {
  all: combinator("all"),
  allSettled: combinator("allSettled"),
  race: combinator("race"),
  reject,
  resolve,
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
  ...Object.values(ELEMENT_FUNCTIONS)
    .flat()
    .map((kind): PromiseAlgorithm => ({ id: PROMISE_ABSTRACT_FUNCTIONS[kind].id, algorithm: elementFunction(kind) })),
];
