// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8071) The promise machinery the Promise family's algorithms share (§27.2.1-2): CreateResolvingFunctions, the
 * settling of a promise with its reaction jobs, NewPromiseResolveThenableJob, and the drain of the realm's job queue
 * (`js.object.enqueue-job`, `js.object.take-jobs`), which the initializer's last helper call is written as.
 *
 * A job is an argument vector whose first element is its kind: a reaction job `[state, reaction, argument]` (the state
 * its promise settled in picks the reaction's handler), a thenable job `[THENABLE, promise, thenable, then]`. A
 * reaction is `[resolve, reject, onFulfilled, onRejected]`: its capability's resolving functions (`undefined` where it
 * has no capability: an Await's, (#8333) `dynamic-async-functions.ts`) and its handlers, `undefined` where the call of
 * `then` passed none that is callable. (#9540) A reaction and a thenable job end in the async context they were made in.
 */
import {
  PROMISE_ABSTRACT_FUNCTIONS,
  PROMISE_STATE,
  type AbstractFunction,
  type PromiseAbstractFunction,
} from "../../shared/contracts/promise-members.js";
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrType, IrValueId } from "../core/nodes.js";
import { inContextOf, withContext } from "./dynamic-async-context.js";
import { noteReaction, noteRejection } from "./dynamic-command-failures.js";
import { forEachArgument, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { anonymousBuiltin } from "./dynamic-function-methods.js";
import { promiseHook, reportHandled, reportUnhandled } from "./dynamic-host-callbacks.js";
import {
  argumentCount,
  argumentOf,
  attempt,
  callbackCall,
  closureCall,
  realmCall,
  vectorOf,
} from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, numberConst, statementIf } from "./dynamic-value-types.js";

/** A thenable job's kind: no settled state, so no reaction job's. */
const THENABLE = PROMISE_STATE.pending;
/** A reaction's handler for the settled state `s` is its element `s + 1`, after the two resolving functions. */
const HANDLER_OFFSET = 1;
/** The name the Calls of the jobs report where the program has no function dispatcher. */
export const CALLER = "Promise job";

/** IsPromise(value) (§27.2.1.6) into `result`: whether the state of `value`, into `state`, is one of a promise. */
export function isPromise(b: ObjectStaticBuilders, value: IrValueId, state: IrValueId, result: IrValueId): IrInstr[] {
  const none = b.fresh();
  return [
    realmCall("js.object.promise-state", [value], state),
    numberConst(PROMISE_STATE.none, none),
    { kind: "binary", op: "f64.ne", lhs: state, rhs: none, result, resultType: BOOLEAN },
  ];
}

/** The pair CreateResolvingFunctions (§27.2.1.3) makes for one promise. */
export interface ResolvingFunctions {
  readonly instrs: IrInstr[];
  readonly resolve: IrValueId;
  readonly reject: IrValueId;
}

/**
 * (#8091) CreateBuiltinFunction of the anonymous built-in `kind` (§27.2's abstract closures) over `state`, into
 * `result`: a bound function of the built-in, whose call passes `state` before its own arguments, named "" with the
 * built-in's `length`, without [[Construct]].
 */
export function promiseFunction(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  kind: PromiseAbstractFunction | AbstractFunction,
  state: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const builtin = typeof kind === "string" ? PROMISE_ABSTRACT_FUNCTIONS[kind] : kind;
  return anonymousBuiltin(b, instr, builtin, state, result);
}

/**
 * CreateResolvingFunctions(`promise`): each function is the anonymous built-in's over `promise` and the pair's one
 * [[AlreadyResolved]] record (an empty argument vector).
 */
export function createResolvingFunctions(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
): ResolvingFunctions {
  const [absent, record, resolve, reject] = Array.from({ length: 4 }, b.fresh);
  return {
    resolve,
    reject,
    instrs: [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...vectorOf(b, [absent], record, 0),
      ...promiseFunction(b, instr, "resolve", [promise, record], resolve),
      ...promiseFunction(b, instr, "reject", [promise, record], reject),
    ],
  };
}

/**
 * Enqueue NewPromiseReactionJob(`reaction`, `argument`) of a promise settled in the f64 `state` (§9.5
 * HostEnqueuePromiseJob).
 */
export function enqueueReactionJob(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  state: IrValueId,
  reaction: IrValueId,
  argument: IrValueId,
): IrInstr[] {
  const [kind, job] = [b.fresh(), b.fresh()];
  return [
    b.intrinsic(instr, "js.number.box", [state], kind),
    ...vectorOf(b, [kind, reaction, argument], job),
    realmCall("js.object.enqueue-job", [job]),
  ];
}

/** Enqueue NewPromiseResolveThenableJob(`promise`, `thenable`, `then`). */
export function enqueueThenableJob(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  thenable: IrValueId,
  then: IrValueId,
): IrInstr[] {
  const [pending, kind, job] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    numberConst(THENABLE, pending),
    b.intrinsic(instr, "js.number.box", [pending], kind),
    ...withContext(b, instr, [kind, promise, thenable, then], job),
    realmCall("js.object.enqueue-job", [job]),
  ];
}

/**
 * FulfillPromise / RejectPromise (§27.2.1.4, §27.2.1.7) of the pending `promise` into `state` with `value`, then
 * TriggerPromiseReactions: one reaction job per reaction it held, in order. Nobody hears of the rejection of one that
 * `isHandled` although it held none.
 */
export function settlePromise(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  state: typeof PROMISE_STATE.fulfilled | typeof PROMISE_STATE.rejected,
  value: IrValueId,
  isHandled?: true,
): IrInstr[] {
  const isReported = state === PROMISE_STATE.rejected && !isHandled;
  const [settled, reactions, zero, count] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  return [
    ...promiseHook(b, instr, "settled", promise),
    numberConst(state, settled),
    realmCall("js.object.promise-settle", [promise, settled, value], reactions),
    numberConst(0, zero),
    argumentCount(reactions, count),
    ...(isReported ? [...reportUnhandled(b, instr, promise, count), ...noteRejection(b, instr, promise, count)] : []),
    ...forEachArgument(b, "promise reaction index", reactions, zero, count, (reaction) =>
      enqueueReactionJob(b, instr, settled, reaction, value),
    ),
  ];
}

/** Call(`fn`, undefined, «`argument`») for its effects. */
export function callWith(b: ObjectStaticBuilders, instr: IrInstr, fn: IrValueId, argument: IrValueId): IrInstr[] {
  const absent = b.fresh();
  return [
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...callbackCall(b, instr, CALLER, fn, absent, [argument], b.fresh()),
  ];
}

/** The slot of a mark of `type`, which tells what a completion is, and the mark of a normal and of an abrupt one. */
interface CompletionMarks {
  readonly slot: number;
  readonly type: IrType;
  readonly returned: IrValueId;
  readonly threw: IrValueId;
}

/** A completion kept past the `try` it is caught by, as `value` with its mark. `read` stands behind that `try`. */
export function completionRecord(b: ObjectStaticBuilders, name: string, marks: CompletionMarks) {
  const kept = b.slot(name, { kind: "externref" });
  const [outcome, mark, value] = [b.fresh(), b.fresh(), b.fresh()];
  const recorded = (with_: IrValueId, argument: IrValueId): IrInstr[] => [
    writeSlot(marks.slot, with_),
    writeSlot(kept, argument),
  ];
  return {
    mark,
    value,
    returned: (argument: IrValueId) => recorded(marks.returned, argument),
    threw: (argument: IrValueId) => recorded(marks.threw, argument),
    /** The completion of `run`, which answers a value. */
    completed: (run: Arm): IrInstr =>
      attempt(b, `${name} error`, [...run(outcome), ...recorded(marks.returned, outcome)], (error) =>
        recorded(marks.threw, error),
      ),
    read: [readSlot(marks.slot, mark, marks.type), readSlot(kept, value, CARRIER)],
  };
}

/**
 * The settling of a completion by a pair of resolving functions: which of them is called, and with what, is recorded
 * while the completion is caught, and `call` makes that one call after it, so a throw of the function is not caught.
 */
function settlement(b: ObjectStaticBuilders, instr: IrInstr, resolve: IrValueId, reject: IrValueId) {
  const slot = b.slot("promise settler", { kind: "externref" });
  const marks = { slot, type: CARRIER, returned: resolve, threw: reject };
  const record = completionRecord(b, "promise settled value", marks);
  return { ...record, call: [...record.read, ...callWith(b, instr, record.mark, record.value)] };
}

/**
 * NewPromiseReactionJob's job (§27.2.2.1) of a promise settled in the f64 `state`: the handler's result resolves the
 * derived promise and its throw rejects it; without a handler the argument passes through, fulfilling or rejecting as
 * the promise settled. Either way one resolving function is called once, after the handler, where the reaction has a
 * capability (step 1.f).
 */
function reactionJob(b: ObjectStaticBuilders, instr: IrInstr, job: IrValueId, state: IrValueId): IrInstr[] {
  const [reaction, argument] = [argumentOf(b, job, 1), argumentOf(b, job, 2)];
  const [resolve, reject] = [argumentOf(b, reaction.value, 0), argumentOf(b, reaction.value, 1)];
  const [offset, position, handler, fulfilled, isFulfilled, absent] = Array.from({ length: 6 }, b.fresh);
  const settle = settlement(b, instr, resolve.value, reject.value);
  const unhandled = b.holds(instr, handler, ["undefined"]);
  // (#8333) Only an Await's reaction has no capability, so only a program with an async function or generator asks.
  const awaits = holdsFamily(b.program, "asyncFunction") || holdsFamily(b.program, "asyncGenerator");
  const withoutCapability = awaits ? b.holds(instr, resolve.value, ["undefined"]) : undefined;
  const body: IrInstr[] = [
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
        statementIf(isFulfilled, settle.returned(argument.value), settle.threw(argument.value)),
      ],
      [
        b.intrinsic(instr, "js.value.undefined", [], absent),
        settle.completed((r) => callbackCall(b, instr, CALLER, handler, absent, [argument.value], r)),
      ],
    ),
    ...(withoutCapability
      ? [...withoutCapability.instrs, statementIf(withoutCapability.cond, [], settle.call)]
      : settle.call),
  ];
  return [...reaction.instrs, ...inContextOf(b, instr, reaction.value, body, "reaction")];
}

/** NewPromiseResolveThenableJob's job (§27.2.2.2): `then` called on the thenable with fresh resolving functions. */
function thenableJob(b: ObjectStaticBuilders, instr: IrInstr, job: IrValueId): IrInstr[] {
  const [promise, thenable, then] = [1, 2, 3].map((index) => argumentOf(b, job, index));
  const resolving = createResolvingFunctions(b, instr, promise!.value);
  const body: IrInstr[] = [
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
  return inContextOf(b, instr, job, body, "thenable");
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

/** (#9098) js2's own function that runs the queued jobs at once, for the callbacks of Node's timers and `nextTick`. */
export const RUN_JOBS_ENTRY = "__js2wasm_run_jobs";

/** Its legalized call: a program without promises queues none. */
export const runJobs = (b: ObjectStaticBuilders, instr: IrInstr): IrInstr[] =>
  holdsFamily(b.program, "promise") ? drainJobs(b, instr) : [];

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

/**
 * PerformPromiseThen's steps 9-12 (§27.2.5.4.1) for `reaction` on `promise`, which is in the f64 `state`: appended
 * while the promise is pending, else its job enqueued with the promise's result.
 */
export function reactTo(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  state: IrValueId,
  reaction: IrValueId,
): IrInstr[] {
  const [pending, isPending, settledWith] = Array.from({ length: 3 }, b.fresh);
  return [
    numberConst(PROMISE_STATE.pending, pending),
    { kind: "binary", op: "f64.eq", lhs: state, rhs: pending, result: isPending, resultType: BOOLEAN },
    statementIf(
      isPending,
      [realmCall("js.object.promise-react", [promise, reaction])],
      [
        ...reportHandled(b, instr, promise, state),
        realmCall("js.object.promise-result", [promise], settledWith),
        ...enqueueReactionJob(b, instr, state, reaction, settledWith),
        ...noteReaction(b, promise, state, reaction),
      ],
    ),
  ];
}
