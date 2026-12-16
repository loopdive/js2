// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8071) The promise machinery the Promise family's algorithms share (§27.2.1-2): CreateResolvingFunctions, the
 * settling of a promise with its reaction jobs, NewPromiseResolveThenableJob, and the drain of the realm's job queue
 * (`js.object.enqueue-job`, `js.object.take-jobs`), which the initializer's last helper call is written as.
 *
 * A job is an argument vector whose first element is its kind: a reaction job `[state, reaction, argument]` (the state
 * its promise settled in picks the reaction's handler), a thenable job `[THENABLE, promise, thenable, then]`. A
 * reaction is `[resolve, reject, onFulfilled, onRejected]`: its capability's resolving functions and its handlers,
 * `undefined` where the call of `then` passed none that is callable.
 */
import { FUNCTION_CONSTRUCTOR_KIND } from "../../shared/contracts/function-constructor-kind.js";
import { PROMISE_RESOLVING_FUNCTIONS, PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_BIND } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { forEachArgument, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, argumentOf, callbackCall, closureCall, realmCall, vectorOf } from "./dynamic-realm-calls.js";
import { I32 } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";

/** A thenable job's kind: no settled state, so no reaction job's. */
const THENABLE = PROMISE_STATE.pending;
/** A reaction's handler for the settled state `s` is its element `s + 1`, after the two resolving functions. */
const HANDLER_OFFSET = 1;
/** The name the Calls of the jobs report where the program has no function dispatcher. */
const CALLER = "Promise job";

/** The pair CreateResolvingFunctions (§27.2.1.3) makes for one promise. */
export interface ResolvingFunctions {
  readonly instrs: IrInstr[];
  readonly resolve: IrValueId;
  readonly reject: IrValueId;
}

/**
 * CreateResolvingFunctions(`promise`): each function is a bound function of its anonymous built-in over `promise` and
 * the pair's one [[AlreadyResolved]] record (an empty argument vector), named "" with `length` 1, without [[Construct]].
 */
export function createResolvingFunctions(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
): ResolvingFunctions {
  const [absent, record, name, nameValue, length, none, no] = Array.from({ length: 7 }, b.fresh);
  const bound = (id: string, result: IrValueId): IrInstr[] => {
    const [target, bindings] = [b.fresh(), b.fresh()];
    return [
      ...b.realmIntrinsic(id, target),
      ...vectorOf(b, [absent, promise, record], bindings),
      closureCall(IR_CLOSURE_BIND, [target, bindings], result),
      realmCall("js.object.init-function", [result, nameValue, length, none, no]),
    ];
  };
  const [resolve, reject] = [b.fresh(), b.fresh()];
  return {
    resolve,
    reject,
    instrs: [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...vectorOf(b, [absent], record, 0),
      b.text("", name),
      carried(name, nameValue),
      numberConst(1, length),
      { kind: "const", value: { kind: "i32", value: FUNCTION_CONSTRUCTOR_KIND.none }, result: none, resultType: I32 },
      { kind: "const", value: { kind: "bool", value: false }, result: no, resultType: BOOLEAN },
      ...bound(PROMISE_RESOLVING_FUNCTIONS.resolve, resolve),
      ...bound(PROMISE_RESOLVING_FUNCTIONS.reject, reject),
    ],
  };
}

/** `body`, and `caught` of the value it throws in its place (the program's exception tag: no abort is caught). */
export function attempt(
  b: ObjectStaticBuilders,
  name: string,
  body: IrInstr[],
  caught: (error: IrValueId) => IrInstr[],
): IrInstr {
  const payloadSlot = b.slot(name, { kind: "externref" });
  const error = b.fresh();
  return {
    kind: "try",
    body,
    catchClause: { payloadSlot, body: [readSlot(payloadSlot, error, CARRIER), ...caught(error)] },
    result: null,
    resultType: null,
  };
}

/** Enqueue the job of kind `kind` (an f64) with `elements` (§9.5 HostEnqueuePromiseJob). */
function enqueue(b: ObjectStaticBuilders, instr: IrInstr, kind: IrValueId, elements: readonly IrValueId[]): IrInstr[] {
  const [boxed, job] = [b.fresh(), b.fresh()];
  return [
    b.intrinsic(instr, "js.number.box", [kind], boxed),
    ...vectorOf(b, [boxed, ...elements], job),
    realmCall("js.object.enqueue-job", [job]),
  ];
}

/** Enqueue NewPromiseReactionJob(`reaction`, `argument`) of a promise settled in the f64 `state`. */
export const enqueueReactionJob = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  state: IrValueId,
  reaction: IrValueId,
  argument: IrValueId,
): IrInstr[] => enqueue(b, instr, state, [reaction, argument]);

/** Enqueue NewPromiseResolveThenableJob(`promise`, `thenable`, `then`). */
export function enqueueThenableJob(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  thenable: IrValueId,
  then: IrValueId,
): IrInstr[] {
  const kind = b.fresh();
  return [numberConst(THENABLE, kind), ...enqueue(b, instr, kind, [promise, thenable, then])];
}

/**
 * FulfillPromise / RejectPromise (§27.2.1.4, §27.2.1.7) of the pending `promise` into `state` with `value`, then
 * TriggerPromiseReactions: one reaction job per reaction it held, in order.
 */
export function settlePromise(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  state: typeof PROMISE_STATE.fulfilled | typeof PROMISE_STATE.rejected,
  value: IrValueId,
): IrInstr[] {
  const [settled, reactions, zero, count] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  return [
    numberConst(state, settled),
    realmCall("js.object.promise-settle", [promise, settled, value], reactions),
    numberConst(0, zero),
    argumentCount(reactions, count),
    ...forEachArgument(b, "promise reaction index", reactions, zero, count, (reaction) =>
      enqueueReactionJob(b, instr, settled, reaction, value),
    ),
  ];
}

/** Call(`fn`, undefined, «`argument`») for its effects. */
function callWith(b: ObjectStaticBuilders, instr: IrInstr, fn: IrValueId, argument: IrValueId): IrInstr[] {
  const absent = b.fresh();
  return [
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...callbackCall(b, instr, CALLER, fn, absent, [argument], b.fresh()),
  ];
}

/**
 * NewPromiseReactionJob's job (§27.2.2.1) of a promise settled in the f64 `state`: the handler's result resolves the
 * derived promise and its throw rejects it; without a handler the argument passes through, fulfilling or rejecting as
 * the promise settled. Either way one resolving function is called once, after the handler.
 */
function reactionJob(b: ObjectStaticBuilders, instr: IrInstr, job: IrValueId, state: IrValueId): IrInstr[] {
  const [reaction, argument] = [argumentOf(b, job, 1), argumentOf(b, job, 2)];
  const [resolve, reject] = [argumentOf(b, reaction.value, 0), argumentOf(b, reaction.value, 1)];
  const [offset, position, handler, fulfilled, isFulfilled, absent, outcome, fn, result] = Array.from(
    { length: 9 },
    b.fresh,
  );
  const settler = b.slot("promise job settler", { kind: "externref" });
  const settled = b.slot("promise job value", { kind: "externref" });
  const settleWith = (with_: IrValueId, value: IrValueId): IrInstr[] => [
    writeSlot(settler, with_),
    writeSlot(settled, value),
  ];
  const unhandled = b.holds(instr, handler, ["undefined"]);
  return [
    ...reaction.instrs,
    ...argument.instrs,
    ...resolve.instrs,
    ...reject.instrs,
    numberConst(HANDLER_OFFSET, offset),
    { kind: "binary", op: "f64.add", lhs: state, rhs: offset, result: position, resultType: F64 },
    closureCall(IR_CLOSURE_ARGUMENT, [reaction.value, position], handler),
    ...unhandled.instrs,
    statementIf(
      unhandled.cond,
      [
        numberConst(PROMISE_STATE.fulfilled, fulfilled),
        { kind: "binary", op: "f64.eq", lhs: state, rhs: fulfilled, result: isFulfilled, resultType: BOOLEAN },
        statementIf(isFulfilled, settleWith(resolve.value, argument.value), settleWith(reject.value, argument.value)),
      ],
      [
        b.intrinsic(instr, "js.value.undefined", [], absent),
        attempt(
          b,
          "promise handler error",
          [
            ...callbackCall(b, instr, CALLER, handler, absent, [argument.value], outcome),
            ...settleWith(resolve.value, outcome),
          ],
          (error) => settleWith(reject.value, error),
        ),
      ],
    ),
    readSlot(settler, fn, CARRIER),
    readSlot(settled, result, CARRIER),
    ...callWith(b, instr, fn, result),
  ];
}

/** NewPromiseResolveThenableJob's job (§27.2.2.2): `then` called on the thenable with fresh resolving functions. */
function thenableJob(b: ObjectStaticBuilders, instr: IrInstr, job: IrValueId): IrInstr[] {
  const [promise, thenable, then] = [1, 2, 3].map((index) => argumentOf(b, job, index));
  const resolving = createResolvingFunctions(b, instr, promise!.value);
  return [
    ...promise!.instrs,
    ...thenable!.instrs,
    ...then!.instrs,
    ...resolving.instrs,
    attempt(
      b,
      "promise thenable error",
      callbackCall(b, instr, CALLER, then!.value, thenable!.value, [resolving.resolve, resolving.reject], b.fresh()),
      (error) => callWith(b, instr, resolving.reject, error),
    ),
  ];
}

/** The job `job`, by its kind. */
function runJob(b: ObjectStaticBuilders, instr: IrInstr, job: IrValueId): IrInstr[] {
  const kindOf = argumentOf(b, job, 0);
  const [kind, thenable, isThenable] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...kindOf.instrs,
    b.intrinsic(instr, "js.number.unbox", [kindOf.value], kind),
    numberConst(THENABLE, thenable),
    { kind: "binary", op: "f64.eq", lhs: kind, rhs: thenable, result: isThenable, resultType: BOOLEAN },
    statementIf(isThenable, thenableJob(b, instr, job), reactionJob(b, instr, job, kind)),
  ];
}

/**
 * The legalized helper call `__ir_realm_drain_jobs()` that ends the initializer: the queued jobs run in order, those
 * they enqueue after them, until the queue stays empty (the script is done, §9.5: no execution context is running).
 */
export function drainJobs(b: ObjectStaticBuilders, instr: IrInstr): IrInstr[] {
  const queue = b.slot("promise jobs", { kind: "externref" });
  const [first, current, empty, pending, jobs, zero, count, next] = Array.from({ length: 8 }, b.fresh);
  return [
    realmCall("js.object.take-jobs", [], first),
    writeSlot(queue, first),
    {
      kind: "while.loop",
      cond: [
        readSlot(queue, current, CARRIER),
        { kind: "unary", op: "ref.is_null", rand: current, result: empty, resultType: BOOLEAN },
        { kind: "unary", op: "i32.eqz", rand: empty, result: pending, resultType: BOOLEAN },
      ],
      condValue: pending,
      body: [
        readSlot(queue, jobs, CARRIER),
        numberConst(0, zero),
        argumentCount(jobs, count),
        ...forEachArgument(b, "promise job index", jobs, zero, count, (job) => runJob(b, instr, job)),
        realmCall("js.object.take-jobs", [], next),
        writeSlot(queue, next),
      ],
      result: null,
      resultType: null,
    },
  ];
}
