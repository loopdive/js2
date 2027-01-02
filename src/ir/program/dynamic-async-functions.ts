// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8333) Async functions (§27.7.5) in the dynamic-value legalization. The body of an async function is a coroutine: a
 * generator object nothing but this module reaches, whose frame suspends at each `await` with the awaited value
 * (`async/generator-closures.ts`). AsyncFunctionStart makes the function's promise and resumes the coroutine once;
 * Await (§27.7.5.3) takes PromiseResolve(%Promise%, value) and reacts to it with two closures over the record of the
 * coroutine and its promise's resolving functions, each of which resumes the coroutine with the settled value in its own mode. A
 * coroutine that completes resolves the promise with its return value; one that throws rejects it.
 */
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import { withContext } from "./dynamic-async-context.js";
import { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import { AWAIT_FUNCTIONS, PROMISE_STATE, type AbstractFunction } from "../../shared/contracts/promise-members.js";
import { ASYNC_FUNCTION_PROTOTYPE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { endUnsettled } from "./dynamic-command-failures.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { pendingPromise } from "./dynamic-host-callbacks.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { PROMISE_ID } from "./dynamic-promise-capability.js";
import { callWith, createResolvingFunctions, promiseFunction, reactTo, settlePromise } from "./dynamic-promise-jobs.js";
import { promiseResolve } from "./dynamic-promise-statics.js";
import type { PromiseAlgorithm } from "./dynamic-promise.js";
import { argumentOf, attempt, plainError, realmCall, vectorOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { sharesConverting } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { sharedCall } from "./shared-function-family.js";
import { START_COROUTINE_HELPER } from "./to-primitive-variants.js";

type Call = Extract<IrInstr, { kind: "call" }>;
type AwaitClosure = "awaitFulfilled" | "awaitRejected";

/** The elements of the record an Await closure is bound over: the coroutine and its promise's resolving functions. */
const STATE = Object.freeze({ coroutine: 0, resolve: 1, reject: 2 } as const);

/** The mode an Await closure resumes its coroutine in: a fulfilment is the `await`'s value, a rejection its throw. */
const CLOSURE_MODE = Object.freeze({ awaitFulfilled: RESUME_MODE.next, awaitRejected: RESUME_MODE.throw } as const);

/** A closure an Await reacts with: the anonymous built-in and the state it is bound over. */
export type AwaitReaction = readonly [kind: AbstractFunction, state: readonly IrValueId[]];

/**
 * Await(`value`) (§27.7.5.3 steps 2-9), reacting with the closures `fulfilled` and `rejected`: a throw of PromiseResolve
 * (a `constructor` getter's) is the `await`'s.
 */
export function awaitValue(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  fulfilled: AwaitReaction,
  rejected: AwaitReaction,
  parent?: IrValueId,
): IrInstr[] {
  const [ctor, promise, promiseState, absent, onFulfilled, onRejected, reaction] = Array.from({ length: 7 }, b.fresh);
  // An observed await needs its own resource for the continuation job.
  const child = b.program.objects.tracksPromiseHooks ? b.fresh() : undefined;
  const resolving = child === undefined ? undefined : createResolvingFunctions(b, instr, child);
  return [
    ...promiseFunction(b, instr, ...fulfilled, onFulfilled),
    ...promiseFunction(b, instr, ...rejected, onRejected),
    attempt(
      b,
      "await promise error",
      [
        ...b.realmIntrinsic(PROMISE_ID, ctor),
        ...promiseResolve(b, instr, ctor, value, promise, parent),
        b.intrinsic(instr, "js.value.undefined", [], absent),
        ...(child === undefined ? [] : pendingPromise(b, instr, child, promise)),
        ...(resolving?.instrs ?? []),
        ...withContext(
          b,
          instr,
          [resolving?.resolve ?? absent, resolving?.reject ?? absent, onFulfilled, onRejected],
          reaction,
          child,
        ),
        realmCall("js.object.promise-state", [promise], promiseState),
        ...reactTo(b, instr, promise, promiseState, reaction),
      ],
      (error) => callWith(b, instr, onRejected, error),
    ),
  ];
}

/**
 * Resume the coroutine of `state` with `sent` in `mode` and act on how it stops: a completion resolves the promise, a
 * throw rejects it, and a suspension awaits the value it suspended with.
 */
function resume(b: ObjectStaticBuilders, instr: IrInstr, state: IrValueId, mode: number, sent: IrValueId): IrInstr[] {
  const [coroutine, resolve, reject] = [STATE.coroutine, STATE.resolve, STATE.reject].map((index) =>
    argumentOf(b, state, index),
  );
  const [value, done] = [b.fresh(), b.fresh()];
  const parent = b.program.objects.tracksPromiseHooks ? argumentOf(b, state, 3) : undefined;
  return [
    ...(parent?.instrs ?? []),
    ...coroutine!.instrs,
    ...resolve!.instrs,
    ...reject!.instrs,
    attempt(
      b,
      "async function error",
      [
        ...b.selectorCall("js.object.generator-resume", [coroutine!.value, sent], mode, value),
        realmCall("js.object.generator-done", [coroutine!.value], done),
        statementIf(
          done,
          callWith(b, instr, resolve!.value, value),
          awaitValue(
            b,
            instr,
            value,
            [AWAIT_FUNCTIONS.awaitFulfilled, [state]],
            [AWAIT_FUNCTIONS.awaitRejected, [state]],
            parent?.value,
          ),
        ),
      ],
      (error) => callWith(b, instr, reject!.value, error),
    ),
  ];
}

/** The [[Call]] of an Await closure on its state record and the value its promise settled with. */
const awaitClosure =
  (kind: AwaitClosure): PromiseAlgorithm["algorithm"] =>
  (b, { instr, args }: BuiltinCall, result) => {
    const [state, settled] = args as [IrValueId, IrValueId];
    return [
      ...resume(b, instr, state, CLOSURE_MODE[kind], settled),
      b.intrinsic(instr, "js.value.undefined", [], result),
    ];
  };

/** `IR_DYN_ASYNC_START(coroutine)`: {@link startCoroutine}. */
export const asyncFunctionStart = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  startCoroutine(b, instr, instr.args[0]!, instr.result!);

/** AsyncFunctionStart (§27.7.5.1) of `coroutine` with a new promise of %Promise%, into `result`: (#9778) shared. */
export const startCoroutine = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  coroutine: IrValueId,
  result: IrValueId,
): IrInstr[] =>
  sharesConverting(b.program)
    ? [sharedCall(instr, START_COROUTINE_HELPER, [coroutine], result, CARRIER)]
    : startInPlace(b, instr, coroutine, result);

/** The body of the shared {@link startCoroutine}. */
export const sharedStartCoroutine = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  startInPlace(b, instr, instr.args[0]!, instr.result!);

function startInPlace(b: ObjectStaticBuilders, instr: IrInstr, coroutine: IrValueId, result: IrValueId): IrInstr[] {
  const [promise, absent, state] = [b.fresh(), b.fresh(), b.fresh()];
  const resolving = createResolvingFunctions(b, instr, promise);
  return [
    ...pendingPromise(b, instr, promise),
    ...resolving.instrs,
    ...vectorOf(
      b,
      [coroutine, resolving.resolve, resolving.reject, ...(b.program.objects.tracksPromiseHooks ? [promise] : [])],
      state,
    ),
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...resume(b, instr, state, RESUME_MODE.next, absent),
    carried(promise, result),
  ];
}

/** {@link startCoroutine} of the coroutine a built-in's shared function `symbol` makes of `args`. */
export function startSharedCoroutine(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  symbol: string,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const coroutine = b.fresh();
  return [
    { kind: "call", target: irRuntimeFuncRef(symbol), args, result: coroutine, resultType: CARRIER },
    ...startCoroutine(b, instr, coroutine, result),
  ];
}

/** Give the function object `fn` the realm's `id` as its [[Prototype]]. */
export function linkFunctionPrototype(b: ObjectStaticBuilders, fn: IrValueId, id: string): IrInstr[] {
  const prototype = b.fresh();
  return [...b.realmIntrinsic(id, prototype), realmCall("js.object.link-constructor-heritage", [fn, prototype])];
}

/** `IR_DYN_ASYNC_FUNCTION(function)`: the [[Prototype]] a new async function has (§15.8.2, §15.8.3, §15.9.4). */
export const asyncFunction = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  linkFunctionPrototype(b, instr.args[0]!, ASYNC_FUNCTION_PROTOTYPE_ID);

/** A new promise of %Promise% rejected with `error`, into `result`. */
function rejectedPromise(b: ObjectStaticBuilders, instr: IrInstr, error: IrValueId, result: IrValueId): IrInstr[] {
  const promise = b.fresh();
  const { instrs, reject } = createResolvingFunctions(b, instr, promise);
  return [
    ...pendingPromise(b, instr, promise),
    ...instrs,
    ...callWith(b, instr, reject, error),
    carried(promise, result),
  ];
}

/**
 * `IR_DYN_ASYNC_REJECTED(error)`: the promise EvaluateAsyncFunctionBody (§15.8.4) and EvaluateAsyncConciseBody (§15.9.3)
 * reject where FunctionDeclarationInstantiation threw `error`.
 */
export const asyncFunctionRejected = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  rejectedPromise(b, instr, instr.args[0]!, instr.result!);

/**
 * `IR_DYN_PROMISE_FULFILL(promise, value)` or, with the state `rejected`, `IR_DYN_PROMISE_REJECT(promise, error)` or
 * `IR_DYN_PROMISE_REJECT_HANDLED(promise, error)`.
 */
export const settledPromise =
  (state: Parameters<typeof settlePromise>[3], isHandled?: true) =>
  (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
    settlePromise(b, instr, instr.args[0]!, state, instr.args[1]!, isHandled);

/** (#8898) `answer`, or where it throws a promise rejected with the error (IfAbruptRejectPromise, §27.2.1.1.1). */
export const orRejected =
  (b: ObjectStaticBuilders, instr: IrInstr, answer: Arm): Arm =>
  (result) => {
    const slot = b.slot("promise or rejection", VALUE);
    const written = (arm: Arm): IrInstr[] => {
      const value = b.fresh();
      return [...arm(value), writeSlot(slot, value)];
    };
    return [
      attempt(b, "rejection", written(answer), (error) => written((r) => rejectedPromise(b, instr, error, r))),
      readSlot(slot, result, CARRIER),
    ];
  };

/**
 * `IR_DYN_ASYNC_OUTCOME(promise)`, once no job is left: throw the reason of a rejected promise, and an error for a
 * pending one, which nothing can settle any more; nothing for a fulfilled one, or (#9257) where the host may yet enter
 * the program to settle it.
 */
export function asyncOutcome(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [promise] = instr.args as [IrValueId];
  const [state, rejected, isRejected, reason, pending, isPending] = Array.from({ length: 6 }, b.fresh);
  return [
    realmCall("js.object.promise-state", [promise], state),
    numberConst(PROMISE_STATE.pending, pending),
    { kind: "binary", op: "f64.eq", lhs: state, rhs: pending, result: isPending, resultType: BOOLEAN },
    ...(b.program.objects.yieldsToHost
      ? []
      : [
          statementIf(isPending, [
            ...endUnsettled(b),
            ...plainError({ ...b, carrier: CARRIER }, "Unsettled top-level await"),
          ]),
        ]),
    numberConst(PROMISE_STATE.rejected, rejected),
    { kind: "binary", op: "f64.eq", lhs: state, rhs: rejected, result: isRejected, resultType: BOOLEAN },
    statementIf(isRejected, [
      realmCall("js.object.promise-result", [promise], reason),
      { kind: "throw", value: reason, result: null, resultType: null },
    ]),
  ];
}

/** The Await closures' algorithms. */
export const AWAIT_ALGORITHMS: readonly PromiseAlgorithm[] = (["awaitFulfilled", "awaitRejected"] as const).map(
  (kind) => ({ id: AWAIT_FUNCTIONS[kind].id, algorithm: awaitClosure(kind) }),
);
