// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8846) The one list of the waiters whose promises the program's agent holds (`dynamic-agent-waiters.ts`), behind the
 * agent's head, and the agent's time.
 */
import { AGENT_NOW, type AGENT_REST, type AGENT_WAIT } from "../../shared/contracts/host-time.js";
import { PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { holdsWaiters } from "./builtin-prototype-keys.js";
import { HEAD, agentHead } from "./dynamic-agent-head.js";
import { carriedText } from "./dynamic-atomic-content.js";
import { INDEX, VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { pendingPromise } from "./dynamic-host-callbacks.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { settlePromise } from "./dynamic-promise-jobs.js";
import { numberElement } from "./dynamic-promise-statics.js";
import { argumentOf, realmCall, setElement, vectorOf } from "./dynamic-realm-calls.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanOf, nullConst, numberConst, statementIf, sum } from "./dynamic-value-types.js";

/** The element an agent waits at or notifies: its TypedArray and its index there (a Number). */
export interface WaitedElement {
  readonly typedArray: IrValueId;
  readonly index: IrValueId;
}

/** A buffer and a Number, which a waiter keeps, and how to get them. */
export interface WaitedPlace {
  readonly buffer: IrValueId;
  readonly position: IrValueId;
  readonly instrs: IrInstr[];
}

/** Where `element` is waited for: its buffer and its byte index in it (a Number), which every view of it shares. */
export function placeOf(b: ObjectStaticBuilders, { typedArray, index }: WaitedElement): WaitedPlace {
  const [buffer, position] = [b.fresh(), b.fresh()];
  const instrs: IrInstr[] = [
    realmCall("js.object.typed-array-buffer", [typedArray], buffer),
    realmCall("js.object.typed-array-byte-offset", [typedArray, index], position),
  ];
  return { buffer, position, instrs };
}

/**
 * The elements of a waiter: the next one as the head's, its place ({@link placeOf}), its deadline and its promise.
 * (#10122) Of a waiter in the list of all programs, `position` is its number there and it has no buffer.
 */
export const WAITER = Object.freeze({ next: 0, buffer: 1, position: 2, deadline: 3, promise: 4 } as const);

export const mayHoldWaiters = ({ objects }: Pick<LegalizationProgram, "objects">): boolean =>
  holdsWaiters(objects.realmFamilies);

/** The time last recorded in `head`, into `recorded`; a program without waiters has no head and records none. */
const recordedTime = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  head: IrValueId | undefined,
  recorded: IrValueId,
): IrInstr[] => (head === undefined ? [numberConst(0, recorded)] : numberElement(b, instr, head, HEAD.now, recorded));

/** The agent's time into `now`. */
export function readNow(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  head: IrValueId | undefined,
  now: IrValueId,
): IrInstr[] {
  const recorded = b.fresh();
  return [...recordedTime(b, instr, head, recorded), realmCall(AGENT_NOW, [recorded], now)];
}

/** Lets the agent's time pass until `deadline` as `contract` does, and records it in `head`. */
export function waitUntil(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  head: IrValueId | undefined,
  deadline: IrValueId,
  contract: typeof AGENT_WAIT | typeof AGENT_REST,
): IrInstr[] {
  const [recorded, now, boxed] = Array.from({ length: 3 }, b.fresh);
  return [
    ...recordedTime(b, instr, head, recorded!),
    realmCall(contract, [recorded!, deadline], now!),
    ...(head === undefined
      ? []
      : [b.intrinsic(instr, "js.number.box", [now!], boxed!), ...setElement(b, head, HEAD.now, boxed!)]),
  ];
}

/** The agent's head, where the program may hold waiters, and its time into `now`. */
export function headAndNow(b: ObjectStaticBuilders, instr: IrInstr, now: IrValueId) {
  const head = mayHoldWaiters(b.program) ? b.fresh() : undefined;
  return {
    head,
    instrs: [...(head === undefined ? [] : agentHead(b, instr, head)), ...readNow(b, instr, head, now)],
  };
}

/** What a walk does at a waiter; where `leaves` (a Boolean) holds, the waiter leaves the list. */
interface Visit {
  readonly instrs: IrInstr[];
  readonly leaves?: IrValueId;
}

/** Visits every waiter in order; the last record left in the list (the head where it is empty) into `last`. */
function walkWaiters(
  b: ObjectStaticBuilders,
  head: IrValueId,
  visit: (waiter: IrValueId) => Visit,
  last = b.fresh(),
): IrInstr[] {
  const place = b.slot("waiter before", VALUE);
  const [checked, ended, more, before] = Array.from({ length: 4 }, b.fresh);
  const next = argumentOf(b, checked!, WAITER.next);
  const waiter = argumentOf(b, before!, WAITER.next);
  const after = argumentOf(b, waiter.value, WAITER.next);
  const { instrs, leaves } = visit(waiter.value);
  const stays = writeSlot(place, waiter.value);
  return [
    writeSlot(place, head),
    {
      kind: "while.loop",
      cond: [
        readSlot(place, checked!, CARRIER),
        ...next.instrs,
        { kind: "unary", op: "ref.is_null", rand: next.value, result: ended!, resultType: BOOLEAN },
        { kind: "unary", op: "i32.eqz", rand: ended!, result: more!, resultType: BOOLEAN },
      ],
      condValue: more!,
      body: [
        readSlot(place, before!, CARRIER),
        ...waiter.instrs,
        ...instrs,
        leaves === undefined
          ? stays
          : statementIf(leaves, [...after.instrs, ...setElement(b, before!, WAITER.next, after.value)], [stays]),
      ],
      result: null,
      resultType: null,
    },
    readSlot(place, last, CARRIER),
  ];
}

/** The value that the promise of `waiter` is fulfilled with. */
export type Outcome = (waiter: IrValueId) => (value: IrValueId) => IrInstr[];
export const woken =
  (b: ObjectStaticBuilders, text: "ok" | "timed-out"): Outcome =>
  () =>
    carriedText(b, text);

/**
 * RemoveWaiters and NotifyWaiter (§25.4.3.10, §25.4.3.12) of the first waiters `matches` holds for, at most `limit` of them:
 * the promise of each is fulfilled with its `outcome` at once, as its agent is the running one. Their number into `count`.
 */
export function settleWaiters(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  head: IrValueId,
  matches: (waiter: IrValueId, result: IrValueId) => IrInstr[],
  limit: IrValueId,
  outcome: Outcome,
  count: IrValueId,
): IrInstr[] {
  const settled = b.slot("settled waiters", INDEX);
  const zero = b.fresh();
  const visit = (waiter: IrValueId): Visit => {
    const [matched, before, within, leaves, value, one, after] = Array.from({ length: 7 }, b.fresh);
    const promise = argumentOf(b, waiter, WAITER.promise);
    return {
      leaves: leaves!,
      instrs: [
        ...matches(waiter, matched!),
        readSlot(settled, before!),
        booleanOf("f64.lt", before!, limit, within!),
        booleanOf("i32.and", matched!, within!, leaves!),
        statementIf(leaves!, [
          ...promise.instrs,
          ...outcome(waiter)(value!),
          ...settlePromise(b, instr, promise.value, PROMISE_STATE.fulfilled, value!),
          numberConst(1, one!),
          sum(before!, one!, after!),
          writeSlot(settled, after!),
        ]),
      ],
    };
  };
  return [numberConst(0, zero), writeSlot(settled, zero), ...walkWaiters(b, head, visit), readSlot(settled, count)];
}

/** AddWaiter (§25.4.3.8) of a new pending `promise` at a place, for `timeout` milliseconds (Infinity: without end). */
export function addWaiter(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { buffer, position, instrs }: WaitedPlace,
  timeout: IrValueId,
  promise: IrValueId,
): IrInstr[] {
  const [head, now, deadline, none, waiter, last] = Array.from({ length: 6 }, b.fresh);
  const [boxedPosition, boxedDeadline] = [b.fresh(), b.fresh()];
  return [
    ...instrs,
    ...agentHead(b, instr, head!),
    ...readNow(b, instr, head!, now!),
    sum(now!, timeout, deadline!),
    b.intrinsic(instr, "js.number.box", [position], boxedPosition),
    b.intrinsic(instr, "js.number.box", [deadline!], boxedDeadline),
    ...pendingPromise(b, instr, promise),
    nullConst(none!),
    ...vectorOf(b, [none!, buffer, boxedPosition, boxedDeadline, promise], waiter!),
    ...walkWaiters(b, head!, () => ({ instrs: [] }), last!),
    ...setElement(b, last!, WAITER.next, waiter!),
  ];
}

/** The earliest deadline of the waiters in `head` into `deadline`; Infinity where none has one. */
export function earliestDeadline(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  head: IrValueId,
  deadline: IrValueId,
): IrInstr[] {
  const earliest = b.slot("earliest deadline", INDEX);
  const infinity = b.fresh();
  const lower = (waiter: IrValueId): Visit => {
    const [own, least, earlier] = Array.from({ length: 3 }, b.fresh);
    return {
      instrs: [
        ...numberElement(b, instr, waiter, WAITER.deadline, own!),
        readSlot(earliest, least!),
        booleanOf("f64.lt", own!, least!, earlier!),
        statementIf(earlier!, [writeSlot(earliest, own!)]),
      ],
    };
  };
  return [
    numberConst(Infinity, infinity),
    writeSlot(earliest, infinity),
    ...walkWaiters(b, head, lower),
    readSlot(earliest, deadline),
  ];
}

/** Whether a waiter has that deadline. */
export const isEarliest =
  (b: ObjectStaticBuilders, instr: IrInstr, deadline: IrValueId) =>
  (waiter: IrValueId, result: IrValueId): IrInstr[] => {
    const own = b.fresh();
    return [...numberElement(b, instr, waiter, WAITER.deadline, own), booleanOf("f64.eq", own, deadline, result)];
  };
