// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8333) Async functions (§27.7.5) in the dynamic-value legalization. The body of an async function is a coroutine: a
 * generator object nothing but this module reaches, whose frame suspends at each `await` with the awaited value
 * (`async-function-closures.ts`). AsyncFunctionStart makes the function's promise and resumes the coroutine once;
 * Await (§27.7.5.3) takes PromiseResolve(%Promise%, value) and reacts to it with two closures over the coroutine and
 * the promise's resolving functions, each of which resumes the coroutine with the settled value in its own mode. A
 * coroutine that completes resolves the promise with its return value; one that throws rejects it.
 */
import { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import { PROMISE_ABSTRACT_FUNCTIONS } from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { PROMISE_ID } from "./dynamic-promise-capability.js";
import { callWith, createResolvingFunctions, promiseFunction } from "./dynamic-promise-jobs.js";
import { promiseResolve } from "./dynamic-promise-statics.js";
import { reactTo, type PromiseAlgorithm } from "./dynamic-promise.js";
import { attempt, realmCall, vectorOf } from "./dynamic-realm-calls.js";
import { carried, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;
type AwaitClosure = "awaitFulfilled" | "awaitRejected";

/** What an Await closure is bound over: the coroutine and its promise's resolving functions. */
type Coroutine = readonly [coroutine: IrValueId, resolve: IrValueId, reject: IrValueId];

/** The mode an Await closure resumes its coroutine in: a fulfilment is the `await`'s value, a rejection its throw. */
const CLOSURE_MODE = Object.freeze({ awaitFulfilled: RESUME_MODE.next, awaitRejected: RESUME_MODE.throw } as const);

/**
 * Await(`value`) of the suspended `state` (§27.7.5.3 steps 2-9): a throw of PromiseResolve (a `constructor` getter's)
 * is the `await`'s.
 */
function awaitValue(b: ObjectStaticBuilders, instr: IrInstr, state: Coroutine, value: IrValueId): IrInstr[] {
  const [ctor, promise, absent, onFulfilled, onRejected, reaction] = Array.from({ length: 6 }, b.fresh);
  return [
    ...promiseFunction(b, instr, "awaitFulfilled", state, onFulfilled),
    ...promiseFunction(b, instr, "awaitRejected", state, onRejected),
    attempt(
      b,
      "await promise error",
      [
        ...b.realmIntrinsic(PROMISE_ID, ctor),
        ...promiseResolve(b, instr, ctor, value, promise),
        b.intrinsic(instr, "js.value.undefined", [], absent),
        ...vectorOf(b, [absent, absent, onFulfilled, onRejected], reaction),
        ...reactTo(b, instr, promise, reaction),
      ],
      (error) => callWith(b, instr, onRejected, error),
    ),
  ];
}

/**
 * Resume `state`'s coroutine with `sent` in `mode` and act on how it stops: a completion resolves the promise, a throw
 * rejects it, and a suspension awaits the value it suspended with.
 */
function resume(b: ObjectStaticBuilders, instr: IrInstr, state: Coroutine, mode: number, sent: IrValueId): IrInstr {
  const [coroutine, resolve, reject] = state;
  const [value, done] = [b.fresh(), b.fresh()];
  return attempt(
    b,
    "async function error",
    [
      ...b.selectorCall("js.object.generator-resume", [coroutine, sent], mode, value),
      realmCall("js.object.generator-done", [coroutine], done),
      statementIf(done, callWith(b, instr, resolve, value), awaitValue(b, instr, state, value)),
    ],
    (error) => callWith(b, instr, reject, error),
  );
}

/** The [[Call]] of an Await closure on its coroutine state and the value its promise settled with. */
const awaitClosure =
  (kind: AwaitClosure): PromiseAlgorithm["algorithm"] =>
  (b, { instr, args }: BuiltinCall, result) => {
    const [coroutine, resolve, reject, settled] = args as [...Coroutine, IrValueId];
    return [
      resume(b, instr, [coroutine, resolve, reject], CLOSURE_MODE[kind], settled),
      b.intrinsic(instr, "js.value.undefined", [], result),
    ];
  };

/** `IR_DYN_ASYNC_START(coroutine)`: AsyncFunctionStart (§27.7.5.1) with a new promise of %Promise%, its answer. */
export function asyncFunctionStart(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [coroutine] = instr.args as [IrValueId];
  const [promise, absent] = [b.fresh(), b.fresh()];
  const resolving = createResolvingFunctions(b, instr, promise);
  return [
    realmCall("js.object.create-promise", [], promise),
    ...resolving.instrs,
    b.intrinsic(instr, "js.value.undefined", [], absent),
    resume(b, instr, [coroutine, resolving.resolve, resolving.reject], RESUME_MODE.next, absent),
    carried(promise, instr.result!),
  ];
}

/** The Await closures' algorithms. */
export const AWAIT_ALGORITHMS: readonly PromiseAlgorithm[] = (["awaitFulfilled", "awaitRejected"] as const).map(
  (kind) => ({ id: PROMISE_ABSTRACT_FUNCTIONS[kind].id, algorithm: awaitClosure(kind) }),
);
