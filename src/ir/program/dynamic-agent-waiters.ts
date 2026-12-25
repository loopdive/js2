// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8846) The waiters of `Atomics.waitAsync` (§25.4.1): a program is one agent, so each one is that agent's own promise,
 * which a later `Atomics.notify` or the end of its timeout fulfils. The specification's list per block and position is
 * here one list in the order of the waits, whose waiters name theirs: a linked list of records ({@link WAITER}) behind
 * the agent's one head ({@link HEAD}).
 *
 * Time. The agent waits only while it has nothing to run: in a blocking `wait` ({@link AGENT_WAIT}), and, until the
 * earliest deadline ({@link AGENT_REST}), when the job queue is empty (HostEnqueueTimeoutJob asks for at least the timeout, after the running
 * job). Waiters so time out in the order of their deadlines and after every job already queued; one without a timeout,
 * never notified, stays pending.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { AGENT_NOW, AGENT_REST, AGENT_WAIT } from "../../shared/contracts/host-time.js";
import { PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import { AGENT_ENTRIES } from "../../shared/contracts/test262-agent-entries.js";
import { HEAD, agentHead, setElement } from "./dynamic-agent-head.js";
import { throwUnhandledRejection } from "./dynamic-command-failures.js";
import { INDEX, VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { nonNegative } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callWith, drainJobs, settlePromise } from "./dynamic-promise-jobs.js";
import { numberElement } from "./dynamic-promise-statics.js";
import { argumentOf, dataObject, realmCall, vectorOf } from "./dynamic-realm-calls.js";
import { boxedBoolean } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import {
  BOOLEAN,
  CARRIER,
  booleanConst,
  booleanOf,
  carried,
  nullConst,
  numberConst,
  statementIf,
  sum,
} from "./dynamic-value-types.js";

/** The element an agent waits at or notifies: its TypedArray and its index there (a Number). */
export interface WaitedElement {
  readonly typedArray: IrValueId;
  readonly index: IrValueId;
}

/** Where `element` is waited for: its buffer and its byte index in it (a Number), which every view of it shares. */
function placeOf(b: ObjectStaticBuilders, { typedArray, index }: WaitedElement) {
  const [buffer, position] = [b.fresh(), b.fresh()];
  const instrs: IrInstr[] = [
    realmCall("js.object.typed-array-buffer", [typedArray], buffer),
    realmCall("js.object.typed-array-byte-offset", [typedArray, index], position),
  ];
  return { buffer, position, instrs };
}

/** The elements of a waiter: the next one as the head's, its place ({@link placeOf}), its deadline and its promise. */
const WAITER = Object.freeze({ next: 0, buffer: 1, position: 2, deadline: 3, promise: 4 } as const);

/** Whether a program may hold a waiter: one that spells `waitAsync` holds both families (`source-plain-objects.ts`). */
export const mayHoldWaiters = (program: LegalizationProgram): boolean =>
  holdsFamily(program, "atomics") && holdsFamily(program, "promise");

/** The time last recorded in `head`, into `recorded`; a program without waiters has no head and records none. */
const recordedTime = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  head: IrValueId | undefined,
  recorded: IrValueId,
): IrInstr[] => (head === undefined ? [numberConst(0, recorded)] : numberElement(b, instr, head, HEAD.now, recorded));

/** The agent's time into `now`. */
function readNow(b: ObjectStaticBuilders, instr: IrInstr, head: IrValueId | undefined, now: IrValueId): IrInstr[] {
  const recorded = b.fresh();
  return [...recordedTime(b, instr, head, recorded), realmCall(AGENT_NOW, [recorded], now)];
}

/** Lets the agent's time pass until `deadline` as `contract` does; the time then into `now`, and recorded in `head`. */
function waitUntil(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  head: IrValueId | undefined,
  deadline: IrValueId,
  contract: typeof AGENT_WAIT | typeof AGENT_REST,
  now = b.fresh(),
): IrInstr[] {
  const [recorded, boxed] = Array.from({ length: 2 }, b.fresh);
  return [
    ...recordedTime(b, instr, head, recorded!),
    realmCall(contract, [recorded!, deadline], now),
    ...(head === undefined
      ? []
      : [b.intrinsic(instr, "js.number.box", [now], boxed!), ...setElement(b, head, HEAD.now, boxed!)]),
  ];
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

/**
 * RemoveWaiters and NotifyWaiter (§25.4.3.10, §25.4.3.12) of the first waiters `matches` holds for, at most `limit` of them:
 * the promise of each is fulfilled with `outcome` at once, as its agent is the running one. Their number into `count`.
 */
function settleWaiters(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  head: IrValueId,
  matches: (waiter: IrValueId, result: IrValueId) => IrInstr[],
  limit: IrValueId,
  outcome: "ok" | "timed-out",
  count: IrValueId,
): IrInstr[] {
  const settled = b.slot("settled waiters", INDEX);
  const zero = b.fresh();
  const visit = (waiter: IrValueId): Visit => {
    const [matched, before, within, leaves, text, value, one, after] = Array.from({ length: 8 }, b.fresh);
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
          b.text(outcome, text!),
          carried(text!, value!),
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

/** AddWaiter (§25.4.3.8) of a new pending `promise` at `element`, for `timeout` milliseconds (Infinity: without end). */
export function addWaiter(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: WaitedElement,
  timeout: IrValueId,
  promise: IrValueId,
): IrInstr[] {
  const { buffer, position, instrs } = placeOf(b, element);
  const [head, now, deadline, none, waiter, last] = Array.from({ length: 6 }, b.fresh);
  const [boxedPosition, boxedDeadline] = [b.fresh(), b.fresh()];
  return [
    ...instrs,
    ...agentHead(b, instr, head!),
    ...readNow(b, instr, head!, now!),
    sum(now!, timeout, deadline!),
    b.intrinsic(instr, "js.number.box", [position], boxedPosition),
    b.intrinsic(instr, "js.number.box", [deadline!], boxedDeadline),
    realmCall("js.object.create-promise", [], promise),
    nullConst(none!),
    ...vectorOf(b, [none!, buffer, boxedPosition, boxedDeadline, promise], waiter!),
    ...walkWaiters(b, head!, () => ({ instrs: [] }), last!),
    ...setElement(b, last!, WAITER.next, waiter!),
  ];
}

/** `{ async, value }`, what `waitAsync` returns. */
export const asyncResult = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  async: boolean,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] => {
  const boxed = b.fresh();
  return [
    ...boxedBoolean(b, instr, (r) => [booleanConst(async, r)], boxed),
    ...dataObject(
      b,
      [
        ["async", boxed],
        ["value", value],
      ],
      result,
    ),
  ];
};

/** Lets the agent's time pass by `timeout`, the finite one of a blocking wait nothing ended. */
export function passTime(b: ObjectStaticBuilders, instr: IrInstr, timeout: IrValueId): IrInstr[] {
  const [now, later] = Array.from({ length: 2 }, b.fresh);
  const head = mayHoldWaiters(b.program) ? b.fresh() : undefined;
  return [
    ...(head === undefined ? [] : agentHead(b, instr, head)),
    ...readNow(b, instr, head, now!),
    sum(now!, timeout, later!),
    ...waitUntil(b, instr, head, later!, AGENT_WAIT),
  ];
}

/** The number of waiters at `element`, at most `limit`, that `Atomics.notify` wakes (§25.4.15), into `count`. */
export function notifyWaiters(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: WaitedElement,
  limit: IrValueId,
  count: IrValueId,
): IrInstr[] {
  const { buffer, position, instrs } = placeOf(b, element);
  const head = b.fresh();
  const matches = (waiter: IrValueId, result: IrValueId): IrInstr[] => {
    const [at, sameBuffer, samePosition] = Array.from({ length: 3 }, b.fresh);
    const block = argumentOf(b, waiter, WAITER.buffer);
    return [
      ...block.instrs,
      b.intrinsic(instr, "js.value.strict_eq", [block.value, buffer], sameBuffer!),
      ...numberElement(b, instr, waiter, WAITER.position, at!),
      booleanOf("f64.eq", at!, position, samePosition!),
      booleanOf("i32.and", sameBuffer!, samePosition!, result),
    ];
  };
  return [...instrs, ...agentHead(b, instr, head), ...settleWaiters(b, instr, head, matches, limit, "ok", count)];
}

/**
 * The timeout job (§25.4.3.15) of the waiter with the earliest deadline, (#4365) where `until` is given only one at or
 * before it; whether there was one into `expired`.
 */
function expireEarliest(b: ObjectStaticBuilders, instr: IrInstr, expired: IrValueId, until?: IrValueId): IrInstr[] {
  const earliest = b.slot("earliest deadline", INDEX);
  const [head, infinity, deadline, one, now] = Array.from({ length: 5 }, b.fresh);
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
  const isEarliest = (waiter: IrValueId, result: IrValueId): IrInstr[] => {
    const own = b.fresh();
    return [...numberElement(b, instr, waiter, WAITER.deadline, own), booleanOf("f64.eq", own, deadline!, result)];
  };
  // A program that returns to its host also says that there is nothing to wait for.
  const yields = until === undefined && b.program.objects.yieldsToHost === true;
  const rest = (now: IrValueId): IrInstr[] => waitUntil(b, instr, head!, deadline!, AGENT_REST, now);
  const timeout = [numberConst(1, one!), ...settleWaiters(b, instr, head!, isEarliest, one!, "timed-out", b.fresh())];
  return [
    ...agentHead(b, instr, head!),
    numberConst(Infinity, infinity!),
    writeSlot(earliest, infinity!),
    ...walkWaiters(b, head!, lower),
    readSlot(earliest, deadline!),
    ...(yields
      ? [...rest(now!), booleanOf("f64.le", deadline!, now!, expired), statementIf(expired, timeout)]
      : [
          until === undefined
            ? booleanOf("f64.lt", deadline!, infinity!, expired)
            : booleanOf("f64.le", deadline!, until, expired),
          statementIf(expired, [...rest(now!), ...timeout]),
        ]),
  ];
}

/**
 * While a waiter has a deadline (where `until` is given, one at or before it): `before`, then the earliest one's timeout.
 */
function expireInOrder(b: ObjectStaticBuilders, instr: IrInstr, before: IrInstr[], until?: IrValueId): IrInstr {
  const expired = b.fresh();
  return {
    kind: "while.loop",
    cond: [...before, ...expireEarliest(b, instr, expired, until)],
    condValue: expired,
    body: [],
    result: null,
    resultType: null,
  };
}

/**
 * The legalized helper call that ends the initializer: the realm's queued jobs ({@link drainJobs}), then, while a waiter
 * has a deadline, the earliest one's timeout and the jobs it queued. (#9257) Where the host has to run meanwhile, the call
 * ends before a deadline that is not reached, and the host makes it again.
 */
export function drainAgentJobs(b: ObjectStaticBuilders, instr: IrInstr): IrInstr[] {
  const jobs = [...drainJobs(b, instr), ...throwUnhandledRejection(b, instr)];
  return mayHoldWaiters(b.program) ? [expireInOrder(b, instr, jobs)] : jobs;
}

/**
 * The legalized helper call after an error that ends the start: what is left to run runs. (#9157) A command ends with that
 * error, so no time passes for it any more.
 */
export const drainLastJobs = (b: ObjectStaticBuilders, instr: IrInstr): IrInstr[] =>
  b.program.objects.isCommand ? drainJobs(b, instr) : drainAgentJobs(b, instr);

type Call = Extract<IrInstr, { kind: "call" }>;
type EntryAlgorithm = readonly [name: string, algorithm: (b: ObjectStaticBuilders, instr: Call) => IrInstr[]];

/**
 * `__js2wasm_agent_clock(ms)`: lets the time pass by the Number `ms` (none where it is NaN or below 0), then times out
 * each waiter whose deadline it reached, in their order; it answers the time then. No job runs in between, so the
 * order of the timeouts is all that the time each one took could tell.
 */
function agentClock(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [number, ms, head, now] = Array.from({ length: 4 }, b.fresh);
  return [
    ...b.toNumber(instr, instr.args[0]!, number!),
    ...nonNegative(b, number!, ms!),
    ...passTime(b, instr, ms!),
    ...agentHead(b, instr, head!),
    ...readNow(b, instr, head!, now!),
    expireInOrder(b, instr, [], now!),
    b.intrinsic(instr, "js.number.box", [now!], instr.result!),
  ];
}

/** `__js2wasm_agent_woken(promise)`: the value of a waiter's fulfilled `promise`, else undefined. */
function agentWoken(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [promise] = instr.args as [IrValueId];
  const [state, fulfilled, settled] = Array.from({ length: 3 }, b.fresh);
  return [
    realmCall("js.object.promise-state", [promise], state!),
    numberConst(PROMISE_STATE.fulfilled, fulfilled!),
    booleanOf("f64.eq", state!, fulfilled!, settled!),
    b.branch(
      settled!,
      (r) => [realmCall("js.object.promise-result", [promise], r)],
      (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
      instr.result!,
      CARRIER,
    ),
  ];
}

/** `__js2wasm_agent_scheduler(fn)`: `fn` runs the other agents ({@link letAgentsRun}); it answers undefined. */
function agentScheduler(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const head = b.fresh();
  return [
    ...agentHead(b, instr, head),
    ...setElement(b, head, HEAD.scheduler, instr.args[0]!),
    b.intrinsic(instr, "js.value.undefined", [], instr.result!),
  ];
}

/** (#9257) `__js2wasm_agent_time()`: the milliseconds since the program's start. */
function agentTime(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const now = b.fresh();
  const head = mayHoldWaiters(b.program) ? b.fresh() : undefined;
  return [
    ...(head === undefined ? [] : agentHead(b, instr, head)),
    ...readNow(b, instr, head, now),
    b.intrinsic(instr, "js.number.box", [now], instr.result!),
  ];
}

/** (#4365) The legalized helper calls of the agent's entries. */
export const AGENT_ENTRY_ALGORITHMS: readonly EntryAlgorithm[] = [
  [AGENT_ENTRIES.clock, agentClock],
  [AGENT_ENTRIES.woken, agentWoken],
  [AGENT_ENTRIES.scheduler, agentScheduler],
  [AGENT_ENTRIES.time, agentTime],
];

/**
 * (#4365) Calls the host's scheduler of the other agents, where it has one, in a program that names it: before each
 * Atomics function on an element.
 */
export function letAgentsRun(b: ObjectStaticBuilders, instr: IrInstr): IrInstr[] {
  if (!b.program.objects.schedulesAgents || !mayHoldWaiters(b.program)) return [];
  const [head, none, absent] = Array.from({ length: 3 }, b.fresh);
  const scheduler = argumentOf(b, head!, HEAD.scheduler);
  return [
    ...agentHead(b, instr, head!),
    ...scheduler.instrs,
    { kind: "unary", op: "ref.is_null", rand: scheduler.value, result: absent!, resultType: BOOLEAN },
    statementIf(
      absent!,
      [],
      [b.intrinsic(instr, "js.value.undefined", [], none!), ...callWith(b, instr, scheduler.value, none!)],
    ),
  ];
}
