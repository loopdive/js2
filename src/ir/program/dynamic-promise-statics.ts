// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8091) The statics of %Promise% (§27.2.4): `resolve`, `reject` and the combinators `all`, `allSettled` and `race`,
 * each over NewPromiseCapability of its `this` (`dynamic-promise-capability.ts`), and the [[Call]] of the combinators'
 * element functions.
 *
 * A combinator iterates its argument by `forEachIterated` (a default iterator's indices or, #8097, a program
 * iterator's protocol). GetPromiseResolve, GetIterator and every step run inside one IR `try` whose catch rejects the
 * capability (IfAbruptRejectPromise); a step's throw first closes the iterator (IteratorClose where [[Done]] is false),
 * one of `next` or of its answer does not.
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
import { indexKey } from "./dynamic-array-like.js";
import { forEachIterated } from "./dynamic-for-of.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callCapability, capabilityOf, invokeThen, newPromiseCapability } from "./dynamic-promise-capability.js";
import type { PromiseAlgorithm } from "./dynamic-promise.js";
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

type Algorithm = PromiseAlgorithm["algorithm"];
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

/**
 * An argument of `then` in a combinator's step: the capability's own function, or an element function over the step's
 * element record (allSettled's with the `status` of its object and the key of its argument, §27.2.4.2.2-3).
 */
type Handler =
  | "resolve"
  | "reject"
  | { readonly kind: PromiseAbstractFunction; readonly settled?: readonly [status: string, key: string] };
type ElementFunction = Exclude<Handler, string>;

const HANDLERS: Readonly<Record<Combinator, readonly Handler[]>> = {
  all: [{ kind: "allResolveElement" }, "reject"],
  allSettled: [
    { kind: "allSettledResolveElement", settled: ["fulfilled", "value"] },
    { kind: "allSettledRejectElement", settled: ["rejected", "reason"] },
  ],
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
 * The element record of one step of PerformPromiseAll / AllSettled (§27.2.4.1.1, §27.2.4.2.1 steps 4.d-k) into
 * `record`: `undefined` appended at `index`, a fresh [[AlreadyCalled]], [[RemainingElements]] up by one.
 */
function elementRecord(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  state: { readonly values: IrValueId; readonly capability: IrValueId; readonly remaining: IrValueId },
  index: IrValueId,
  record: IrValueId,
): IrInstr[] {
  const [absent, alreadyCalled, boxed, count] = Array.from({ length: 4 }, b.fresh);
  return [
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...defineElement(b, state.values, index, absent),
    ...vectorOf(b, [absent], alreadyCalled, 0),
    b.intrinsic(instr, "js.number.box", [index], boxed),
    ...vectorOf(b, [alreadyCalled, boxed, state.values, state.capability, state.remaining], record),
    ...countRemaining(b, instr, state.remaining, 1, count),
  ];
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
    const collecting = name !== "race";
    const read = getNamed(b, ctor, "resolve", promiseResolve);
    const callable = b.holds(instr, promiseResolve, ["function"]);
    const state = { values, capability, remaining };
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
function elementFunction({ settled }: ElementFunction): Algorithm {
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
        ...defineElement(b, values.value, index, element),
        ...resolveWhenDone(b, instr, remaining.value, values.value, capability.value),
      ]),
      b.intrinsic(instr, "js.value.undefined", [], result),
    ];
  };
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
