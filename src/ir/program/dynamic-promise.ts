// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8040, #8071) The Promise family (§27.2) of the dynamic-value legalization: the constructor, `then` and `catch` of
 * %Promise.prototype%, and the [[Call]] of the resolving functions' two built-ins. A promise is the realm's promise
 * carrier (`js.object.create-promise`, `realm-promise-bodies.ts`); the jobs and the resolving functions themselves are
 * `dynamic-promise-jobs.ts`', (#8091) NewPromiseCapability `dynamic-promise-capability.ts`' and the statics
 * `dynamic-promise-statics.ts`'.
 */
import { PROMISE_ABSTRACT_FUNCTIONS, PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  PROMISE_ID,
  capabilityExecutor,
  capabilityOf,
  invokeThen,
  newPromiseCapability,
} from "./dynamic-promise-capability.js";
import {
  createResolvingFunctions,
  enqueueReactionJob,
  enqueueThenableJob,
  settlePromise,
} from "./dynamic-promise-jobs.js";
import {
  REALM_TYPE_ERROR,
  attempt,
  callbackCall,
  getNamed,
  operand,
  realmCall,
  requiresNew,
  typeErrorAnswer,
  vectorOf,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import { PROMISE_STATIC_ALGORITHMS } from "./dynamic-promise-statics.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried, numberConst, statementIf } from "./dynamic-value-types.js";

/** `new Promise(executor)` or `Promise(executor)` at `instr`, into its result (§27.2.3.1). */
export function dynamicPromiseConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  const withoutNew = requiresNew(b, instr, "Promise", result);
  if (withoutNew) return withoutNew;
  const notCallable = (r: IrValueId) => typeErrorAnswer(b, instr, "Promise resolver is not a function", r);
  const [executor] = args;
  if (executor === undefined) return notCallable(result);
  const callable = b.holds(instr, executor, ["function"]);
  const construct: Arm = (r) => {
    const [promise, absent] = [b.fresh(), b.fresh()];
    const resolving = createResolvingFunctions(b, instr, promise);
    return [
      realmCall("js.object.create-promise", [], promise),
      ...resolving.instrs,
      b.intrinsic(instr, "js.value.undefined", [], absent),
      attempt(
        b,
        "promise executor error",
        callbackCall(b, instr, "Promise", executor, absent, [resolving.resolve, resolving.reject], b.fresh()),
        (error) => callbackCall(b, instr, "Promise", resolving.reject, absent, [error], b.fresh()),
      ),
      carried(promise, r),
    ];
  };
  return [...callable.instrs, b.branch(callable.cond, construct, notCallable, result, CARRIER)];
}

/**
 * The [[Call]] of a resolve function (§27.2.1.3.2) on its promise, its [[AlreadyResolved]] record and the resolution:
 * once only; the promise itself is a TypeError's rejection, a non-object or an object whose `then` is not callable
 * fulfils, a thenable enqueues its job, and a throwing `then` getter rejects.
 */
function resolveFunction(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [promise, record, resolution] = args as [IrValueId, IrValueId, IrValueId];
  const [claimed, self, message, text, error, then] = Array.from({ length: 6 }, b.fresh);
  const object = holdsObject(b, instr, resolution);
  const callable = b.holds(instr, then, ["function"]);
  const read = getNamed(b, resolution, "then", then);
  const fulfil = (): IrInstr[] => settlePromise(b, instr, promise, PROMISE_STATE.fulfilled, resolution);
  const adopt: IrInstr[] = [
    ...read.instrs,
    read.get,
    ...callable.instrs,
    statementIf(callable.cond, enqueueThenableJob(b, instr, promise, resolution, then), fulfil()),
  ];
  return [
    realmCall("js.object.promise-claim", [record], claimed),
    statementIf(claimed, [
      b.intrinsic(instr, "js.value.strict_eq", [resolution, promise], self),
      statementIf(
        self,
        [
          b.text("Chaining cycle detected for promise #<Promise>", message),
          carried(message, text),
          realmCall(REALM_TYPE_ERROR, [text], error),
          ...settlePromise(b, instr, promise, PROMISE_STATE.rejected, error),
        ],
        [
          ...object.instrs,
          statementIf(
            object.cond,
            [
              attempt(b, "promise then getter error", adopt, (thrown) =>
                settlePromise(b, instr, promise, PROMISE_STATE.rejected, thrown),
              ),
            ],
            fulfil(),
          ),
        ],
      ),
    ]),
    b.intrinsic(instr, "js.value.undefined", [], result),
  ];
}

/** The [[Call]] of a reject function (§27.2.1.3.1): once only, it rejects its promise with the reason. */
function rejectFunction(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [promise, record, reason] = args as [IrValueId, IrValueId, IrValueId];
  const claimed = b.fresh();
  return [
    realmCall("js.object.promise-claim", [record], claimed),
    statementIf(claimed, settlePromise(b, instr, promise, PROMISE_STATE.rejected, reason)),
    b.intrinsic(instr, "js.value.undefined", [], result),
  ];
}

/** `handler` where it is callable, else `undefined` (PerformPromiseThen steps 3-4), into `result`. */
function handlerOf(b: ObjectStaticBuilders, instr: IrInstr, handler: IrValueId, result: IrValueId): IrInstr[] {
  const callable = b.holds(instr, handler, ["function"]);
  return [
    ...callable.instrs,
    b.branch(
      callable.cond,
      (r) => [carried(handler, r)],
      (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
      result,
      CARRIER,
    ),
  ];
}

/**
 * §27.2.5.4 Promise.prototype.then(onFulfilled, onRejected) on the promise `promise` in the f64 `state`, with the
 * derived promise's `capability`: PerformPromiseThen's reaction, appended while `promise` is pending, else its job
 * enqueued with the result.
 */
function performThen(
  b: ObjectStaticBuilders,
  { instr, receiver: promise, args }: BuiltinCall,
  state: IrValueId,
  capability: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [onFulfilled, onRejected] = [operand(b, instr, args[0]), operand(b, instr, args[1])];
  const derived = capabilityOf(b, capability, "promise");
  const resolve = capabilityOf(b, capability, "resolve");
  const reject = capabilityOf(b, capability, "reject");
  const [fulfilled, rejected, reaction, pending, isPending, settledWith] = Array.from({ length: 6 }, b.fresh);
  return [
    ...onFulfilled.instrs,
    ...onRejected.instrs,
    ...derived.instrs,
    ...resolve.instrs,
    ...reject.instrs,
    ...handlerOf(b, instr, onFulfilled.value, fulfilled),
    ...handlerOf(b, instr, onRejected.value, rejected),
    ...vectorOf(b, [resolve.value, reject.value, fulfilled, rejected], reaction),
    numberConst(PROMISE_STATE.pending, pending),
    { kind: "binary", op: "f64.eq", lhs: state, rhs: pending, result: isPending, resultType: BOOLEAN },
    statementIf(
      isPending,
      [realmCall("js.object.promise-react", [promise, reaction])],
      [
        realmCall("js.object.promise-result", [promise], settledWith),
        ...enqueueReactionJob(b, instr, state, reaction, settledWith),
      ],
    ),
    carried(derived.value, result),
  ];
}

/**
 * SpeciesConstructor(`promise`, %Promise%) (§7.3.22) into `result`: %Promise% where `constructor` is `undefined`, is
 * %Promise% itself (whose @@species getter answers it) or has an `undefined` or `null` @@species; a `constructor` that
 * is no object is a TypeError.
 */
function speciesConstructor(b: ObjectStaticBuilders, instr: IrInstr, promise: IrValueId, result: IrValueId): IrInstr[] {
  const [ctor, key, species] = Array.from({ length: 3 }, b.fresh);
  const read = getNamed(b, promise, "constructor", ctor);
  const intrinsic: Arm = (r) => b.realmIntrinsic(PROMISE_ID, r);
  const unset = (value: IrValueId, kinds: readonly CarrierKind[], otherwise: Arm): Arm => {
    const test = b.holds(instr, value, kinds);
    return (r) => [...test.instrs, b.branch(test.cond, intrinsic, otherwise, r, CARRIER)];
  };
  const fromSpecies: Arm = (r) => [
    ...wellKnownSymbol(b, "species", key),
    realmCall("js.object.get", [ctor, key, ctor], species),
    ...unset(species, ["undefined", "null"], (s) => [carried(species, s)])(r),
  ];
  const object = holdsObject(b, instr, ctor);
  const defined: Arm = (r) => [
    ...object.instrs,
    b.branch(
      object.cond,
      builtinMethodChain(b, [() => identityTest(b, instr, PROMISE_ID, ctor, intrinsic)], fromSpecies, CARRIER),
      (s) => typeErrorAnswer(b, instr, "The promise's constructor is not an object", s),
      r,
      CARRIER,
    ),
  ];
  return [...read.instrs, read.get, ...unset(ctor, ["undefined"], defined)(result)];
}

/** `then` behind IsPromise's TypeError, with NewPromiseCapability of the promise's SpeciesConstructor. */
function then(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const [state, none, isPromise, ctor, capability] = Array.from({ length: 5 }, b.fresh);
  const perform: Arm = (r) => [
    ...speciesConstructor(b, instr, receiver, ctor),
    ...newPromiseCapability(b, instr, ctor, capability),
    ...performThen(b, call, state, capability, r),
  ];
  return [
    realmCall("js.object.promise-state", [receiver], state),
    numberConst(PROMISE_STATE.none, none),
    { kind: "binary", op: "f64.ne", lhs: state, rhs: none, result: isPromise, resultType: BOOLEAN },
    b.branch(
      isPromise,
      perform,
      (r) => typeErrorAnswer(b, instr, "Method Promise.prototype.then called on incompatible receiver", r),
      result,
      CARRIER,
    ),
  ];
}

/** §27.2.5.1 Promise.prototype.catch(onRejected): Invoke(promise, "then", « undefined, onRejected »). */
function catchMethod(b: ObjectStaticBuilders, { instr, receiver, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const onRejected = operand(b, instr, args[0]);
  const absent = b.fresh();
  return [
    ...onRejected.instrs,
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...invokeThen(b, instr, "Promise.prototype.catch", receiver, [absent, onRejected.value], result),
  ];
}

/** A Promise algorithm, by the member a call reads it under (none for an anonymous built-in). */
export interface PromiseAlgorithm {
  readonly id: string;
  readonly name?: string;
  /** The realm calls it through a value (`BuiltinRung.realmCalls`): a job calls `then`, a combinator `resolve`. */
  readonly realmCalls?: true;
  readonly algorithm: (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];
}

/** The Promise family's built-in algorithms (`PromiseAlgorithm`), (#8091) the statics' among them. */
export const PROMISE_ALGORITHMS: readonly PromiseAlgorithm[] = [
  { id: realmMethodId("Promise.prototype", "then"), name: "then", realmCalls: true, algorithm: then },
  { id: realmMethodId("Promise.prototype", "catch"), name: "catch", algorithm: catchMethod },
  { id: PROMISE_ABSTRACT_FUNCTIONS.resolve.id, algorithm: resolveFunction },
  { id: PROMISE_ABSTRACT_FUNCTIONS.reject.id, algorithm: rejectFunction },
  { id: PROMISE_ABSTRACT_FUNCTIONS.executor.id, algorithm: capabilityExecutor },
  ...PROMISE_STATIC_ALGORITHMS,
];
