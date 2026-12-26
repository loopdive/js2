// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8791) §27.1.3.15 %IteratorPrototype%[@@dispose] and §27.1.4.2 %AsyncIteratorPrototype%[@@asyncDispose]: a resource
 * that is an iterator is disposed by its `return`. A program that reads the key
 * holds them (`ProgramObjects.symbolKeys`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamedV } from "./dynamic-member-reads.js";
import { performThen } from "./dynamic-promise.js";
import { PROMISE_ID, callCapability, capabilityOf, newPromiseCapability } from "./dynamic-promise-capability.js";
import { isPromise, promiseFunction } from "./dynamic-promise-jobs.js";
import { promiseResolve } from "./dynamic-promise-statics.js";
import { attempt, callbackCall } from "./dynamic-realm-calls.js";
import { carried, statementIf } from "./dynamic-value-types.js";

/** GetMethod(`iterator`, "return"): `missing` where it is `undefined` or `null`, else its call, then `called`. */
function callReturn(
  b: ObjectStaticBuilders,
  { instr, receiver: iterator }: BuiltinCall,
  called: (answer: IrValueId) => IrInstr[],
  missing: IrInstr[],
): IrInstr[] {
  const [method, absent, answer] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...getNamedV(b, instr, iterator, "return", method),
    ...b.anyKind(instr, ["undefined", "null"], method, absent),
    statementIf(absent, missing, [
      ...callbackCall(b, instr, "an iterator's disposer", method, iterator, [], answer),
      ...called(answer),
    ]),
  ];
}

export function iteratorDispose(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  return [...callReturn(b, call, () => [], []), b.intrinsic(call.instr, "js.value.undefined", [], result)];
}

/** A promise of `undefined` once what `return` answers is settled; what throws on the way rejects it. */
export function asyncIteratorDispose(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const [ctor, capability, nothing] = [b.fresh(), b.fresh(), b.fresh()];
  const promise = capabilityOf(b, capability, "promise");
  const settledWith = (answer: IrValueId): IrInstr[] => {
    const [wrapper, unwrap, state, valid] = Array.from({ length: 4 }, b.fresh);
    return [
      ...promiseResolve(b, instr, ctor, answer, wrapper),
      ...isPromise(b, wrapper, state, valid),
      ...promiseFunction(b, instr, "valueThunk", [nothing], unwrap),
      ...performThen(b, { instr, receiver: wrapper, args: [unwrap] }, state, capability, b.fresh()),
    ];
  };
  return [
    ...b.realmIntrinsic(PROMISE_ID, ctor),
    ...newPromiseCapability(b, instr, ctor, capability),
    b.intrinsic(instr, "js.value.undefined", [], nothing),
    attempt(
      b,
      "disposer error",
      callReturn(b, call, settledWith, callCapability(b, instr, capability, "resolve", nothing)),
      (error) => callCapability(b, instr, capability, "reject", error),
    ),
    ...promise.instrs,
    carried(promise.value, result),
  ];
}
