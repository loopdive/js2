// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Functions registered by the embedding: the agent scheduler, rejection watcher and Promise hooks.
 * Each callback has a slot in a realm record, null until the host sets it. Only programs naming the corresponding
 * private entry emit the calls.
 */
import { PROMISE_HOOKS_ENTRY, PROMISE_STATE, TRACK_REJECTIONS_ENTRY } from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, callbackCall, realmCall, realmRecord, setElement } from "./dynamic-realm-calls.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, booleanOf, nullConst, numberConst, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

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

/** The rejection watcher occupies slot zero. Only hook-aware programs need the other slots. */
const HOOK = { init: 1, before: 2, after: 3, settled: 4 } as const;
function watcherRecord(b: ObjectStaticBuilders, record: IrValueId): IrInstr[] {
  const none = b.fresh();
  const slots = Array<IrValueId>(b.program.objects.tracksPromiseHooks ? HOOK.settled + 1 : 1).fill(none);
  return [nullConst(none), ...realmRecord(b, "js.object.rejection-watcher", slots, record)];
}

/** Install only the requested slots. An omitted listener clears its slot, including from inside a job. */
function install(b: ObjectStaticBuilders, instr: Call, slots: readonly number[]): IrInstr[] {
  const result = b.intrinsic(instr, "js.value.undefined", [], instr.result!);
  if (!holdsFamily(b.program, "promise")) return [result];
  const [record, none] = [b.fresh(), b.fresh()];
  const hooks = slots.flatMap((slot, i) => {
    const fn = instr.args[i];
    const set = (value: IrValueId) => setElement(b, record, slot, value);
    if (fn === undefined) return set(none);
    const missing = b.holds(instr, fn, ["undefined"]);
    return [...missing.instrs, statementIf(missing.cond, set(none), set(fn))];
  });
  return [...watcherRecord(b, record), nullConst(none), ...hooks, result];
}

export const trackRejections = (b: ObjectStaticBuilders, instr: Call) => install(b, instr, [0]);
export const trackPromiseHooks = (b: ObjectStaticBuilders, instr: Call) => install(b, instr, Object.values(HOOK));

/** Read the existing record without allocating an initial vector on every event. */
function notify(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  slot: number,
  args: (absent: IrValueId) => readonly IrValueId[],
): IrInstr[] {
  const [none, record, empty] = [b.fresh(), b.fresh(), b.fresh()];
  const entry = slot === 0 ? TRACK_REJECTIONS_ENTRY : PROMISE_HOOKS_ENTRY;
  return [
    nullConst(none),
    realmCall("js.object.rejection-watcher", [none], record),
    { kind: "unary", op: "ref.is_null", rand: record, result: empty, resultType: BOOLEAN },
    statementIf(empty, [], callHostFunction(b, instr, entry, record, slot, args)),
  ];
}

/** Hooks see the actual promise. Only init receives a second argument, the parent of a derived promise. */
export function promiseHook(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  event: keyof typeof HOOK,
  promise: IrValueId,
  parent?: IrValueId,
): IrInstr[] {
  if (!b.program.objects.tracksPromiseHooks) return [];
  return notify(b, instr, HOOK[event], (absent) => (event === "init" ? [promise, parent ?? absent] : [promise]));
}

/** Notify observers after allocation and before the executor runs. */
export function pendingPromise(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  parent?: IrValueId,
): IrInstr[] {
  return [realmCall("js.object.create-promise", [], promise), ...promiseHook(b, instr, "init", promise, parent)];
}

/** HostPromiseRejectionTracker(`promise`, `handled`): the watcher called with both, `handled` as 0 or 1. */
function reportRejection(b: ObjectStaticBuilders, instr: IrInstr, promise: IrValueId, handled: 0 | 1): IrInstr[] {
  const [number, operation] = [b.fresh(), b.fresh()];
  return [
    numberConst(handled, number),
    b.intrinsic(instr, "js.number.box", [number], operation),
    ...notify(b, instr, 0, () => [promise, operation]),
  ];
}

/** The report of `promise` where the f64 `value` is `expected`, in a program that names the entry. */
function reportWhere(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  value: IrValueId,
  expected: number,
  handled: 0 | 1,
): IrInstr[] {
  if (!b.program.objects.tracksRejections) return [];
  const [constant, holds] = [b.fresh(), b.fresh()];
  return [
    numberConst(expected, constant),
    booleanOf("f64.eq", value, constant, holds),
    statementIf(holds, reportRejection(b, instr, promise, handled)),
  ];
}

/** RejectPromise's step 7 for `promise`, which held `count` reactions (an f64): without one, nobody handles it so far. */
export const reportUnhandled = (b: ObjectStaticBuilders, instr: IrInstr, promise: IrValueId, count: IrValueId) =>
  reportWhere(b, instr, promise, count, 0, 0);

/**
 * PerformPromiseThen's step 11.c for `promise`, settled in the f64 `state`. The realm keeps no [[PromiseIsHandled]], so
 * the watcher hears of each reaction to a rejected promise and not only of the first.
 */
export const reportHandled = (b: ObjectStaticBuilders, instr: IrInstr, promise: IrValueId, state: IrValueId) =>
  reportWhere(b, instr, promise, state, PROMISE_STATE.rejected, 1);
