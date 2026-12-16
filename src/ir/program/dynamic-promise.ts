// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8040, #8071) The Promise family (§27.2) of the dynamic-value legalization: the constructor, `then` and `catch` of
 * %Promise.prototype%, and the [[Call]] of the resolving functions' two built-ins. A promise is the realm's promise
 * carrier (`js.object.create-promise`, `realm-promise-bodies.ts`); the jobs and the resolving functions themselves are
 * `dynamic-promise-jobs.ts`'.
 *
 * A capability is always %Promise%'s: `then` on a promise whose `constructor` is another one is the run-time abort,
 * since NewPromiseCapability of such a constructor calls it with an executor built-in the realm does not hold.
 */
import { PROMISE_RESOLVING_FUNCTIONS, PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmConstructorId, realmMethodId } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  createResolvingFunctions,
  enqueueReactionJob,
  enqueueThenableJob,
  settlePromise,
} from "./dynamic-promise-jobs.js";
import {
  REALM_TYPE_ERROR,
  TO_OBJECT,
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
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried, numberConst, statementIf } from "./dynamic-value-types.js";

const PROMISE_ID = realmConstructorId("Promise")!.id;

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
 * §27.2.5.4 Promise.prototype.then(onFulfilled, onRejected) on the promise `promise` in the f64 `state`: the derived
 * promise of %Promise%'s capability, and PerformPromiseThen's reaction, appended while `promise` is pending, else its
 * job enqueued with the result.
 */
function performThen(
  b: ObjectStaticBuilders,
  { instr, receiver: promise, args }: BuiltinCall,
  state: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [onFulfilled, onRejected] = [operand(b, instr, args[0]), operand(b, instr, args[1])];
  const [derived, fulfilled, rejected, reaction, pending, isPending, settledWith] = Array.from({ length: 7 }, b.fresh);
  const capability = createResolvingFunctions(b, instr, derived);
  return [
    ...onFulfilled.instrs,
    ...onRejected.instrs,
    realmCall("js.object.create-promise", [], derived),
    ...capability.instrs,
    ...handlerOf(b, instr, onFulfilled.value, fulfilled),
    ...handlerOf(b, instr, onRejected.value, rejected),
    ...vectorOf(b, [capability.resolve, capability.reject, fulfilled, rejected], reaction),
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
    carried(derived, result),
  ];
}

/**
 * `then` behind IsPromise's TypeError, then SpeciesConstructor(promise, %Promise%) (§7.3.22): a `constructor` that is
 * `undefined` or %Promise% is %Promise%'s capability, one that is no object a TypeError, any other object the run-time
 * abort (its @@species and capability are not modelled).
 */
function then(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const [state, none, isPromise, ctor] = Array.from({ length: 4 }, b.fresh);
  const read = getNamed(b, receiver, "constructor", ctor);
  const unset = b.holds(instr, ctor, ["undefined"]);
  const object = holdsObject(b, instr, ctor);
  const perform: Arm = (r) => performThen(b, call, state, r);
  const capability: Arm = builtinMethodChain(
    b,
    [() => identityTest(b, instr, PROMISE_ID, ctor, perform)],
    (r) => b.abort(instr, "a promise capability of a constructor other than %Promise%", r),
    CARRIER,
  );
  const defined: Arm = (r) => [
    ...object.instrs,
    b.branch(
      object.cond,
      capability,
      (s) => typeErrorAnswer(b, instr, "The promise's constructor is not an object", s),
      r,
      CARRIER,
    ),
  ];
  const species: Arm = (r) => [
    ...read.instrs,
    read.get,
    ...unset.instrs,
    b.branch(unset.cond, perform, defined, r, CARRIER),
  ];
  return [
    realmCall("js.object.promise-state", [receiver], state),
    numberConst(PROMISE_STATE.none, none),
    { kind: "binary", op: "f64.ne", lhs: state, rhs: none, result: isPromise, resultType: BOOLEAN },
    b.branch(
      isPromise,
      species,
      (r) => typeErrorAnswer(b, instr, "Method Promise.prototype.then called on incompatible receiver", r),
      result,
      CARRIER,
    ),
  ];
}

/**
 * §27.2.5.1 Promise.prototype.catch(onRejected): Invoke(promise, "then", « undefined, onRejected »). GetV's ToObject
 * throws for `undefined` and `null`; another primitive's `then` (its wrapper prototype's) is the run-time abort.
 */
function catchMethod(b: ObjectStaticBuilders, { instr, receiver, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const onRejected = operand(b, instr, args[0]);
  const [method, absent] = [b.fresh(), b.fresh()];
  const read = getNamed(b, receiver, "then", method);
  const object = holdsObject(b, instr, receiver);
  const nullish = b.holds(instr, receiver, ["undefined", "null"]);
  const invoke: Arm = (r) => [
    ...read.instrs,
    read.get,
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...callbackCall(b, instr, "Promise.prototype.catch", method, receiver, [absent, onRejected.value], r),
  ];
  const primitive: Arm = (r) => [
    ...nullish.instrs,
    b.branch(
      nullish.cond,
      (s) => typeErrorAnswer(b, instr, TO_OBJECT, s),
      (s) => b.abort(instr, "Promise.prototype.catch on a primitive", s),
      r,
      CARRIER,
    ),
  ];
  return [...onRejected.instrs, ...object.instrs, b.branch(object.cond, invoke, primitive, result, CARRIER)];
}

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];

/** The Promise family's built-in algorithms, by the member a call reads them under (none for a resolving function). */
export const PROMISE_ALGORITHMS: readonly {
  readonly id: string;
  readonly name?: string;
  /** A job calls a thenable's `then` through a value (`BuiltinRung.realmCalls`). */
  readonly realmCalls?: true;
  readonly algorithm: Algorithm;
}[] = [
  { id: realmMethodId("Promise.prototype", "then"), name: "then", realmCalls: true, algorithm: then },
  { id: realmMethodId("Promise.prototype", "catch"), name: "catch", algorithm: catchMethod },
  { id: PROMISE_RESOLVING_FUNCTIONS.resolve, algorithm: resolveFunction },
  { id: PROMISE_RESOLVING_FUNCTIONS.reject, algorithm: rejectFunction },
];
