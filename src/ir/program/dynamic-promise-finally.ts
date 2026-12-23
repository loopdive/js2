// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8096) §27.2.5.3 Promise.prototype.finally(onFinally) and the [[Call]] of its closures.
 *
 * `finally` reads the SpeciesConstructor C of its receiver and Invokes the receiver's `then` with two functions: where
 * `onFinally` is callable, the Then Finally and Catch Finally built-ins over `[onFinally, C]`, else `onFinally` itself
 * twice. Each closure calls `onFinally` with no argument, takes PromiseResolve(C, its result) and Invokes that
 * promise's `then` with a function of its own value: the value thunk returns it, the thrower throws it.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { invokeThen, speciesConstructor } from "./dynamic-promise-capability.js";
import { promiseFunction } from "./dynamic-promise-jobs.js";
import { promiseResolve } from "./dynamic-promise-statics.js";
import type { PromiseAlgorithm } from "./dynamic-promise.js";
import { callbackCall, operand, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { PROMISE_ABSTRACT_FUNCTIONS } from "../../shared/contracts/promise-members.js";

type Algorithm = PromiseAlgorithm["algorithm"];

const NAME = "Promise.prototype.finally";

/** §27.2.5.3: the receiver's `then` Invoked with the closures over `onFinally` and C, or with `onFinally` twice. */
const finallyMethod: Algorithm = (b, { instr, receiver: promise, args }, result) => {
  const onFinally = operand(b, instr, args[0]);
  const object = holdsObject(b, instr, promise);
  const callable = b.holds(instr, onFinally.value, ["function"]);
  const ctor = b.fresh();
  const invoke = (onFulfilled: IrValueId, onRejected: IrValueId, r: IrValueId): IrInstr[] =>
    invokeThen(b, instr, NAME, promise, [onFulfilled, onRejected], r);
  const closures: Arm = (r) => {
    const [thenFinally, catchFinally] = [b.fresh(), b.fresh()];
    return [
      ...promiseFunction(b, instr, "thenFinally", [onFinally.value, ctor], thenFinally),
      ...promiseFunction(b, instr, "catchFinally", [onFinally.value, ctor], catchFinally),
      ...invoke(thenFinally, catchFinally, r),
    ];
  };
  const perform: Arm = (r) => [
    ...speciesConstructor(b, instr, promise, ctor),
    ...callable.instrs,
    b.branch(callable.cond, closures, (s) => invoke(onFinally.value, onFinally.value, s), r, CARRIER),
  ];
  return [
    ...onFinally.instrs,
    ...object.instrs,
    b.branch(
      object.cond,
      perform,
      (r) => typeErrorAnswer(b, instr, `Method ${NAME} called on a non-object`, r),
      result,
      CARRIER,
    ),
  ];
};

/**
 * Then Finally / Catch Finally (§27.2.5.3 steps 6.a, 7.a) on `[onFinally, C]` and the settled `value`:
 * Call(onFinally), PromiseResolve(C, its result), then that promise's `then` Invoked with the `pass` function of
 * `value`.
 */
const finallyClosure =
  (pass: "valueThunk" | "thrower"): Algorithm =>
  (b, { instr, args }, result) => {
    const [onFinally, ctor, value] = args as [IrValueId, IrValueId, IrValueId];
    const [absent, outcome, promise, passed] = Array.from({ length: 4 }, b.fresh);
    return [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...callbackCall(b, instr, NAME, onFinally, absent, [], outcome),
      ...promiseResolve(b, instr, ctor, outcome, promise),
      ...promiseFunction(b, instr, pass, [value], passed),
      ...invokeThen(b, instr, NAME, promise, [passed], result),
    ];
  };

/** `finally`'s algorithm and its closures'. */
export const PROMISE_FINALLY_ALGORITHMS: readonly PromiseAlgorithm[] = [
  { id: realmMethodId("Promise.prototype", "finally"), name: "finally", algorithm: finallyMethod },
  { id: PROMISE_ABSTRACT_FUNCTIONS.thenFinally.id, algorithm: finallyClosure("valueThunk") },
  { id: PROMISE_ABSTRACT_FUNCTIONS.catchFinally.id, algorithm: finallyClosure("thrower") },
  {
    id: PROMISE_ABSTRACT_FUNCTIONS.valueThunk.id,
    algorithm: (_, { args }, result) => [carried(args[0]!, result)],
  },
  {
    id: PROMISE_ABSTRACT_FUNCTIONS.thrower.id,
    // The unreachable `undefined` still defines the call's result, as a realm error's answer does (`realmErrorAnswer`).
    algorithm: (b, { instr, args }, result) => [
      { kind: "throw", value: args[0]!, result: null, resultType: null },
      b.intrinsic(instr, "js.value.undefined", [], result),
    ],
  },
];
