// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8091) The statics of %Promise% (§27.2.4): `resolve`, `reject`, (#8420) `try`, (#8586) `withResolvers` and the
 * combinators `all`, `allSettled`, (#8096) `any`, `race` and (#8586) `allKeyed` and `allSettledKeyed`, each over
 * NewPromiseCapability of its `this` (`dynamic-promise-capability.ts`), and the [[Call]] of the combinators' element
 * functions.
 *
 * A combinator iterates its argument by `forEachIterated` (a default iterator's indices or, #8097, a program
 * iterator's protocol), a keyed one the argument's own enumerable properties (`forEachEnumerableOwn`).
 * GetPromiseResolve, GetIterator and every step run inside one IR `try` whose catch rejects the capability
 * (IfAbruptRejectPromise); a step's throw first closes the iterator (IteratorClose where [[Done]] is false), one of
 * `next` or of its answer does not.
 *
 * `all`, `allSettled` and `any` collect into a realm array (CreateDataProperty per element, so no setter of
 * %Array.prototype% runs), which is the result (`any`'s AggregateError's `errors`) once [[RemainingElements]] reaches
 * 0: no element function is still uncalled then, so none writes it afterwards. An element function is the anonymous
 * built-in's over its element record ({@link ELEMENT}), whose [[AlreadyCalled]] is a claim record
 * (`js.object.promise-claim`) and whose [[RemainingElements]] is the combinator's one counter record, `[count]`
 * (`js.object.promise-record-set`).
 */
import {
  ITERATING_COMBINATORS,
  KEYED_COMBINATORS,
  KEYED_ELEMENT_FUNCTIONS,
  NATIVE_PROMISE_STATICS,
  PROMISE_ABSTRACT_FUNCTIONS,
  PROMISE_STATE,
  type AbstractFunction,
} from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { createDataProperty, emptyArray } from "./dynamic-array-like.js";
import { forEachEnumerableOwn } from "./dynamic-copy-properties.js";
import { createIndex } from "./dynamic-index-operations.js";
import { aggregateError } from "./dynamic-error-constructors.js";
import { forEachIterated } from "./dynamic-iterated-values.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callCapability, capabilityOf, invokeThen, newPromiseCapability } from "./dynamic-promise-capability.js";
import type { PromiseAlgorithm } from "./dynamic-promise.js";
import { isPromise, promiseFunction } from "./dynamic-promise-jobs.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import {
  argumentOf,
  attempt,
  callbackCall,
  callSpliced,
  dataObject,
  operand,
  realmCall,
  setElement,
  typeErrorAnswer,
  vectorOf,
} from "./dynamic-realm-calls.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";

type Algorithm = PromiseAlgorithm["algorithm"];
type Static = (typeof NATIVE_PROMISE_STATICS)[number];
type CombinatorName = (typeof ITERATING_COMBINATORS | typeof KEYED_COMBINATORS)[number];

/** The elements of an element function's record; `place` is where its value goes in `values` ({@link Collection}). */
const ELEMENT = Object.freeze({ alreadyCalled: 0, place: 1, values: 2, capability: 3, remaining: 4 } as const);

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

/** The promise of a new capability of `ctor` into `result`, after `field` is called with `argument`. */
function newCapabilityWith(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  ctor: IrValueId,
  field: "resolve" | "reject",
  argument: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const capability = b.fresh();
  return [
    ...newPromiseCapability(b, instr, ctor, capability),
    ...settledCapability(b, instr, capability, field, argument, result),
  ];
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
  const [state, valid, xCtor, same] = Array.from({ length: 4 }, b.fresh);
  const read = getNamedOf(b, x, "constructor", xCtor);
  const resolved: Arm = (r) => newCapabilityWith(b, instr, ctor, "resolve", x, r);
  const promise: Arm = (r) => [
    ...read.instrs,
    read.get,
    b.intrinsic(instr, "js.value.strict_eq", [xCtor, ctor], same),
    b.branch(same, (s) => [carried(x, s)], resolved, r, CARRIER),
  ];
  return [...isPromise(b, x, state, valid), b.branch(valid, promise, resolved, result, CARRIER)];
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
  return [...reason.instrs, ...newCapabilityWith(b, instr, receiver, "reject", reason.value, result)];
};

/** (#8586) §27.2.4.9 Promise.withResolvers(): a new promise of `this`'s capability and its functions, as an object. */
const withResolvers: Algorithm = (b, { instr, receiver }, result) => {
  const capability = b.fresh();
  const fields = (["promise", "resolve", "reject"] as const).map(
    (name) => [name, capabilityOf(b, capability, name)] as const,
  );
  return [
    ...newPromiseCapability(b, instr, receiver, capability),
    ...fields.flatMap(([, field]) => field.instrs),
    ...dataObject(
      b,
      fields.map(([name, { value }]) => [name, value] as const),
      result,
    ),
  ];
};

/**
 * (#8420) §27.2.4.8 Promise.try(callback, ...args): PromiseResolve(C, x) of what Call(callback, undefined, args) returns
 * (#10096: a promise of C itself), or C's capability rejected with what it throws, its TypeError for a value that is not
 * callable included. `this` is an object, else a TypeError.
 */
const tryCall: Algorithm = (b, { instr, receiver: ctor, args, argumentVector }, result) => {
  const callback = operand(b, instr, args[0]);
  const absent = b.fresh();
  const object = holdsObject(b, instr, ctor);
  const callable = b.callable(instr, callback.value);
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
  const settled: Arm = (r) => {
    const completion = b.slot("Promise.try completion", { kind: "externref" });
    const threw = b.slot("Promise.try threw", { kind: "i32" });
    const [answer, returned, thrown, value, abrupt] = Array.from({ length: 5 }, b.fresh);
    const recorded = (completed: IrValueId, isThrow: boolean, flag: IrValueId): IrInstr[] => [
      booleanConst(isThrow, flag),
      writeSlot(completion, completed),
      writeSlot(threw, flag),
    ];
    return [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...callable.instrs,
      attempt(
        b,
        "Promise.try error",
        [b.branch(callable.cond, call, refused, answer, CARRIER), ...recorded(answer, false, returned)],
        (error) => recorded(error, true, thrown),
      ),
      readSlot(completion, value, CARRIER),
      readSlot(threw, abrupt, BOOLEAN),
      b.branch(
        abrupt,
        (s) => newCapabilityWith(b, instr, ctor, "reject", value, s),
        (s) => promiseResolve(b, instr, ctor, value, s),
        r,
        CARRIER,
      ),
    ];
  };
  return [
    ...callback.instrs,
    ...object.instrs,
    b.branch(
      object.cond,
      settled,
      (r) => typeErrorAnswer(b, instr, "Promise.try called on non-object", r),
      result,
      CARRIER,
    ),
  ];
};

/** The Number element `index` of a record, unboxed into `result`. */
export function numberElement(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  record: IrValueId,
  index: number,
  result: IrValueId,
) {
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
  const [count, step, boxed] = Array.from({ length: 3 }, b.fresh);
  return [
    ...numberElement(b, instr, remaining, 0, count),
    numberConst(delta, step),
    { kind: "binary", op: "f64.add", lhs: count, rhs: step, result, resultType: F64 },
    b.intrinsic(instr, "js.number.box", [result], boxed),
    ...setElement(b, remaining, 0, boxed),
  ];
}

/**
 * (#8586) How a collecting combinator keeps its values: `define` puts one at its `place` in the object `create` makes
 * (CreateDataProperty, so no setter runs), and an element record holds that place as the carrier `box` makes.
 */
interface Collection {
  readonly create: (b: ObjectStaticBuilders, values: IrValueId) => IrInstr[];
  readonly define: (b: ObjectStaticBuilders, values: IrValueId, place: IrValueId, value: IrValueId) => IrInstr[];
  readonly box: (b: ObjectStaticBuilders, instr: IrInstr, place: IrValueId, result: IrValueId) => IrInstr;
  readonly unbox: (b: ObjectStaticBuilders, instr: IrInstr, place: IrValueId, result: IrValueId) => IrInstr;
}
/** An Array, by the Number of the element. */
const LIST: Collection = {
  create: emptyArray,
  define: (_b, values, place, value) => [createIndex(values, place, value)],
  box: (b, instr, place, result) => b.intrinsic(instr, "js.number.box", [place], result),
  unbox: (b, instr, place, result) => b.intrinsic(instr, "js.number.unbox", [place], result),
};
/**
 * CreateKeyedPromiseCombinatorResultObject's object without a prototype, by property key. It is made before the first
 * step, not of a list of keys after the last: no program code reaches it until the capability resolves with it.
 */
const KEYED: Collection = {
  create: (_b, values) => [realmCall("js.object.create-null", [], values)],
  define: createDataProperty,
  box: (_b, _instr, place, result) => carried(place, result),
  unbox: (_b, _instr, place, result) => carried(place, result),
};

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
      readonly fn: AbstractFunction;
      readonly settled?: readonly [status: string, key: string];
      /** (#8096) Its last call rejects with an AggregateError of the values instead of resolving with them. */
      readonly aggregate?: true;
    };
type ElementFunction = Exclude<Handler, string>;
const FULFILLED = ["fulfilled", "value"] as const;
const REJECTED = ["rejected", "reason"] as const;

/** What sets one combinator apart: what it visits, `then`'s two arguments and, but for `race`, where its values go. */
interface Combinator {
  readonly visit: typeof forEachIterated;
  readonly handlers: readonly Handler[];
  readonly collection?: Collection;
}

const COMBINATORS: Readonly<Record<CombinatorName, Combinator>> = {
  all: {
    visit: forEachIterated,
    handlers: [{ fn: PROMISE_ABSTRACT_FUNCTIONS.allResolveElement }, "reject"],
    collection: LIST,
  },
  allKeyed: {
    visit: forEachEnumerableOwn,
    handlers: [{ fn: KEYED_ELEMENT_FUNCTIONS.allKeyedResolveElement }, "reject"],
    collection: KEYED,
  },
  allSettled: {
    visit: forEachIterated,
    handlers: [
      { fn: PROMISE_ABSTRACT_FUNCTIONS.allSettledResolveElement, settled: FULFILLED },
      { fn: PROMISE_ABSTRACT_FUNCTIONS.allSettledRejectElement, settled: REJECTED },
    ],
    collection: LIST,
  },
  allSettledKeyed: {
    visit: forEachEnumerableOwn,
    handlers: [
      { fn: KEYED_ELEMENT_FUNCTIONS.allSettledKeyedResolveElement, settled: FULFILLED },
      { fn: KEYED_ELEMENT_FUNCTIONS.allSettledKeyedRejectElement, settled: REJECTED },
    ],
    collection: KEYED,
  },
  any: {
    visit: forEachIterated,
    handlers: ["resolve", { fn: PROMISE_ABSTRACT_FUNCTIONS.anyRejectElement, aggregate: true }],
    collection: LIST,
  },
  race: { visit: forEachIterated, handlers: ["resolve", "reject"] },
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
  return { value: fn, instrs: promiseFunction(b, instr, handler.fn, [record], fn) };
}

/**
 * The element record of one step of PerformPromiseAll / AllSettled / (#8096) Any (§27.2.4.1.1, §27.2.4.2.1 steps
 * 4.d-k, §27.2.4.3.1 steps 8.d-k) into `record`: `undefined` appended at `place`, a fresh [[AlreadyCalled]],
 * [[RemainingElements]] up by one.
 */
function elementRecord(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  collection: Collection,
  state: Collected,
  place: IrValueId,
  record: IrValueId,
): IrInstr[] {
  const [absent, alreadyCalled, boxed, count] = Array.from({ length: 4 }, b.fresh);
  return [
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...collection.define(b, state.values, place, absent),
    ...vectorOf(b, [absent], alreadyCalled, 0),
    collection.box(b, instr, place, boxed),
    ...vectorOf(b, [alreadyCalled, boxed, state.values, state.capability, state.remaining], record),
    ...countRemaining(b, instr, state.remaining, 1, count),
  ];
}

/**
 * §27.2.4.1 Promise.all, §27.2.4.2 Promise.allSettled, (#8096) §27.2.4.3 Promise.any and §27.2.4.5 Promise.race:
 * C's capability (its TypeError throws), then inside IfAbruptRejectPromise GetPromiseResolve(C) and each value's
 * Invoke(C.resolve(value), "then", …); `all` and `allSettled` resolve with their values once every element is
 * settled, `any` throws its AggregateError once every element is rejected. (#8586) await-dictionary's Promise.allKeyed
 * and Promise.allSettledKeyed are `all` and `allSettled` over an object's own enumerable properties, by their keys.
 */
function combinator(name: CombinatorName): Algorithm {
  const { visit, handlers: kinds, collection } = COMBINATORS[name];
  return (b, { instr, receiver: ctor, args }, result) => {
    const source = operand(b, instr, args[0]);
    const [capability, promiseResolve, values, one, boxed, remaining] = Array.from({ length: 6 }, b.fresh);
    const read = getNamedOf(b, ctor, "resolve", promiseResolve);
    const callable = b.callable(instr, promiseResolve);
    const state = { values, capability, remaining };
    const done = (list: IrValueId): IrInstr[] => {
      if (name !== "any") return callCapability(b, instr, capability, "resolve", list);
      const error = b.fresh();
      return [...aggregateError(b, list, error), { kind: "throw", value: error, result: null, resultType: null }];
    };
    const step = (value: IrValueId, place: IrValueId): IrInstr[] => {
      const [next, record] = [b.fresh(), b.fresh()];
      const handlers = kinds.map((handler) => handlerOf(b, instr, handler, capability, record));
      return [
        ...callbackCall(b, instr, `Promise.${name}`, promiseResolve, ctor, [value], next),
        ...(collection ? elementRecord(b, instr, collection, state, place, record) : []),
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
      ...(collection
        ? [
            ...collection.create(b, values),
            numberConst(1, one),
            b.intrinsic(instr, "js.number.box", [one], boxed),
            ...vectorOf(b, [boxed], remaining),
          ]
        : []),
      ...visit(b, instr, source.value, `Promise.${name}`, step),
      ...(collection ? settleWhenDone(b, instr, state, done) : []),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
    const promise = capabilityOf(b, capability, "promise");
    return [
      ...source.instrs,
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
  const [text, value] = [b.fresh(), b.fresh()];
  return [
    b.text(status, text),
    carried(text, value),
    ...dataObject(
      b,
      [
        ["status", value],
        [key, x],
      ],
      result,
    ),
  ];
}

/**
 * The [[Call]] of an element function (§27.2.4.1.2, §27.2.4.2.2-3, (#8096) §27.2.4.3.2) on its record and its
 * argument `x`: once only, the element (`x`, or allSettled's object) stored at its place in the `collection`, then
 * [[RemainingElements]] down by one.
 */
function elementFunction({ settled, aggregate }: ElementFunction, collection: Collection): Algorithm {
  return (b, { instr, args }, result) => {
    const [record, x] = args as [IrValueId, IrValueId];
    const alreadyCalled = argumentOf(b, record, ELEMENT.alreadyCalled);
    const boxed = argumentOf(b, record, ELEMENT.place);
    const values = argumentOf(b, record, ELEMENT.values);
    const capability = argumentOf(b, record, ELEMENT.capability);
    const remaining = argumentOf(b, record, ELEMENT.remaining);
    const [claimed, place, element] = Array.from({ length: 3 }, b.fresh);
    return [
      ...alreadyCalled.instrs,
      realmCall("js.object.promise-claim", [alreadyCalled.value], claimed),
      statementIf(claimed, [
        ...boxed.instrs,
        collection.unbox(b, instr, boxed.value, place),
        ...values.instrs,
        ...capability.instrs,
        ...remaining.instrs,
        ...(settled ? settledObject(b, settled, x, element) : [carried(x, element)]),
        ...collection.define(b, values.value, place, element),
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
  allKeyed: combinator("allKeyed"),
  allSettled: combinator("allSettled"),
  allSettledKeyed: combinator("allSettledKeyed"),
  any: combinator("any"),
  race: combinator("race"),
  reject,
  resolve,
  try: tryCall,
  withResolvers,
};

/** The [[Call]]s of the element functions of the combinators `names`. */
const elementAlgorithms = (names: readonly CombinatorName[]): readonly PromiseAlgorithm[] =>
  names.flatMap((name) => {
    const { handlers, collection } = COMBINATORS[name];
    return handlers.flatMap((handler) =>
      typeof handler === "string" || collection === undefined
        ? []
        : [{ id: handler.fn.id, algorithm: elementFunction(handler, collection) }],
    );
  });

/** The statics' algorithms and the iterating combinators' element functions'. */
export const PROMISE_STATIC_ALGORITHMS: readonly PromiseAlgorithm[] = [
  ...NATIVE_PROMISE_STATICS.map(
    (name): PromiseAlgorithm => ({
      id: realmMethodId("Promise", name),
      name,
      ...(name === "resolve" ? { realmCalls: true as const } : {}),
      algorithm: STATIC_ALGORITHMS[name],
    }),
  ),
  ...elementAlgorithms(ITERATING_COMBINATORS),
];

/** (#8586) The keyed combinators' element functions, for a program that names one (`RealmFamily` `keyedPromise`). */
export const KEYED_ELEMENT_ALGORITHMS = elementAlgorithms(KEYED_COMBINATORS);
