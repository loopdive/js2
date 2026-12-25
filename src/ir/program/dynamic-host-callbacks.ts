// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions that the code around a program hands the realm: (#4365) the scheduler of the Test262 host's agents and
 * (#9327) the watcher of rejections (HostPromiseRejectionTracker, §27.2.1.9). The realm keeps each in an element of one of
 * its records, null until the host sets it, and calls it only in a program that names its private entry.
 */
import { PROMISE_STATE, TRACK_REJECTIONS_ENTRY } from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, callbackCall, realmCall, vectorOf } from "./dynamic-realm-calls.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, booleanOf, nullConst, numberConst, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** Element `index` of the realm's `record` becomes `value`. */
export const setElement = (b: ObjectStaticBuilders, record: IrValueId, index: number, value: IrValueId): IrInstr[] => {
  const position = b.fresh();
  return [numberConst(index, position), realmCall("js.object.promise-record-set", [record, position, value])];
};

/** Calls the function in element `index` of `record`, where the host has set one, with `argumentsOf(undefined)`. */
export function callHostFunction(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  caller: string,
  record: IrValueId,
  index: number,
  argumentsOf: (absent: IrValueId) => readonly IrValueId[],
): IrInstr[] {
  const [absent, isUnset] = [b.fresh(), b.fresh()];
  const held = argumentOf(b, record, index);
  return [
    ...held.instrs,
    { kind: "unary", op: "ref.is_null", rand: held.value, result: isUnset, resultType: BOOLEAN },
    statementIf(
      isUnset,
      [],
      [
        b.intrinsic(instr, "js.value.undefined", [], absent),
        ...callbackCall(b, instr, caller, held.value, absent, argumentsOf(absent), b.fresh()),
      ],
    ),
  ];
}

/** The watcher's record, whose one element is the function. */
function watcherRecord(b: ObjectStaticBuilders, record: IrValueId): IrInstr[] {
  const [none, initial] = [b.fresh(), b.fresh()];
  return [
    nullConst(none),
    ...vectorOf(b, [none], initial),
    realmCall("js.object.rejection-watcher", [initial], record),
  ];
}

/** The legalized `__js2wasm_track_rejections(watcher)`; it answers undefined. A program without promises rejects none. */
export function trackRejections(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const record = b.fresh();
  return [
    ...(holdsFamily(b.program, "promise")
      ? [...watcherRecord(b, record), ...setElement(b, record, 0, instr.args[0]!)]
      : []),
    b.intrinsic(instr, "js.value.undefined", [], instr.result!),
  ];
}

/** HostPromiseRejectionTracker(`promise`, `handled`): the watcher called with both, `handled` as 0 or 1. */
function reportRejection(b: ObjectStaticBuilders, instr: IrInstr, promise: IrValueId, handled: 0 | 1): IrInstr[] {
  const [record, number, operation] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...watcherRecord(b, record),
    numberConst(handled, number),
    b.intrinsic(instr, "js.number.box", [number], operation),
    ...callHostFunction(b, instr, TRACK_REJECTIONS_ENTRY, record, 0, () => [promise, operation]),
  ];
}

/** RejectPromise's step 7 for `promise`, which held `count` reactions (an f64): without one, nobody handles it so far. */
export function reportUnhandled(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  count: IrValueId,
): IrInstr[] {
  if (!b.program.objects.tracksRejections) return [];
  const [none, isUnhandled] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, none),
    booleanOf("f64.eq", count, none, isUnhandled),
    statementIf(isUnhandled, reportRejection(b, instr, promise, 0)),
  ];
}

/**
 * PerformPromiseThen's step 11.c for `promise`, settled in the f64 `state`. The realm keeps no [[PromiseIsHandled]], so
 * the watcher hears of each reaction to a rejected promise and not only of the first.
 */
export function reportHandled(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  state: IrValueId,
): IrInstr[] {
  if (!b.program.objects.tracksRejections) return [];
  const [rejected, isRejected] = [b.fresh(), b.fresh()];
  return [
    numberConst(PROMISE_STATE.rejected, rejected),
    booleanOf("f64.eq", state, rejected, isRejected),
    statementIf(isRejected, reportRejection(b, instr, promise, 1)),
  ];
}
