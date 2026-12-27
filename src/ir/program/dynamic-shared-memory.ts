// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10122) The Atomics functions and the idle agent of a program that shares its buffers' bytes with programs on other
 * threads (`ProgramObjects.sharesBytes`). An element may change at any time, so a write that depends on it is tried until
 * nobody came between. All waiters of all programs are in one list there. A promise's waiter is in the program's own list
 * too (`dynamic-waiter-list.ts`), and is looked at while the program has nothing to run.
 */
import { THREAD_HOST_CONTRACT } from "../../shared/contracts/thread-host.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { agentHead } from "./dynamic-agent-head.js";
import { carriedText, type AtomicContent } from "./dynamic-atomic-content.js";
import { requireBrand } from "./dynamic-builtin-methods.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { numberElement } from "./dynamic-promise-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import {
  BOOLEAN,
  CARRIER,
  booleanOf,
  difference,
  nullConst,
  numberConst,
  statementIf,
  sum,
} from "./dynamic-value-types.js";
import {
  addWaiter,
  earliestDeadline,
  headAndNow,
  isEarliest,
  mayHoldWaiters,
  readNow,
  settleWaiters,
  WAITER,
  type Outcome,
  type WaitedElement,
} from "./dynamic-waiter-list.js";

type Call = Extract<IrInstr, { kind: "call" }>;
const negated = (rand: IrValueId, result: IrValueId): IrInstr => ({
  kind: "unary",
  op: "i32.eqz",
  rand,
  result,
  resultType: BOOLEAN,
});

/** `round` again and again as long as the Boolean it answers holds. */
const repeatWhile = (again: IrValueId, round: IrInstr[]): IrInstr => ({
  kind: "while.loop",
  cond: round,
  condValue: again,
  body: [],
  result: null,
  resultType: null,
});

/**
 * The element's value into `result`, once `attempt` with that value has answered that nothing is left to do: the one before
 * the write, if it wrote.
 */
export function untilUndisturbed(
  b: ObjectStaticBuilders,
  read: (value: IrValueId) => IrInstr[],
  attempt: (old: IrValueId, done: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  const last = b.slot("element before", VALUE);
  const [old, done, again] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    repeatWhile(again, [...read(old), writeSlot(last, old), ...attempt(old, done), negated(done, again)]),
    readSlot(last, result, CARRIER),
  ];
}

/** The write of a converted operand where the element still has the value `old`; whether it was written into `done`. */
export function replaceElement(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  content: AtomicContent,
  { typedArray, index }: WaitedElement,
  [old, operand]: readonly [IrValueId, IrValueId],
  done: IrValueId,
): IrInstr[] {
  const value = b.fresh();
  return [
    ...content.valueOf(instr, operand, value),
    realmCall("js.object.shared-element-replace", [typedArray, index, old, value], done),
  ];
}

/** `wait` of a new waiter at the element, where it has the value of a converted operand; else `otherwise`. */
export const enlisted =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    content: AtomicContent,
    { typedArray, index }: WaitedElement,
    expected: IrValueId,
    wait: (waiter: IrValueId) => Arm,
    otherwise: Arm,
  ): Arm =>
  (r) => {
    const [value, waiter, none, isEnlisted] = Array.from({ length: 4 }, b.fresh);
    return [
      ...content.valueOf(instr, expected, value!),
      realmCall("js.object.shared-element-wait", [typedArray, index, value!], waiter!),
      numberConst(0, none!),
      booleanOf("f64.lt", none!, waiter!, isEnlisted!),
      b.branch(isEnlisted!, wait(waiter!), otherwise, r, CARRIER),
    ];
  };

/** Takes the waiter with the number `waiter` out of the list of all programs, and says how its wait ended. */
const leaveList =
  (b: ObjectStaticBuilders, waiter: IrValueId): Arm =>
  (r) => {
    const isWoken = b.fresh();
    return [
      realmCall("js.object.shared-waiter-leave", [waiter], isWoken),
      b.branch(isWoken, carriedText(b, "ok"), carriedText(b, "timed-out"), r, CARRIER),
    ];
  };

/** The thread sleeps until `waiter` is woken, for `timeout` milliseconds at most (Infinity: without end). */
export const blockThread =
  (b: ObjectStaticBuilders, instr: IrInstr, waiter: IrValueId, timeout: IrValueId): Arm =>
  (r) => {
    const [start, deadline, mail, isWoken, now, inTime, waits, sleeps, rest] = Array.from({ length: 9 }, b.fresh);
    const { head, instrs } = headAndNow(b, instr, start!);
    return [
      ...instrs,
      sum(start!, timeout, deadline!),
      // The mail is read first: if the waiter is woken after that, there is other mail.
      repeatWhile(sleeps!, [
        realmCall("js.object.shared-mail", [], mail!),
        realmCall("js.object.shared-waiter-woken", [waiter], isWoken!),
        negated(isWoken!, waits!),
        ...readNow(b, instr, head, now!),
        booleanOf("f64.lt", now!, deadline!, inTime!),
        booleanOf("i32.and", waits!, inTime!, sleeps!),
        difference(deadline!, now!, rest!),
        statementIf(sleeps!, [realmCall("js.object.shared-mail-wait", [mail!, rest!])]),
      ]),
      ...leaveList(b, waiter)(r),
    ];
  };

/** A new pending `promise` for the waiter with the number `position`. */
export function promiseFor(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  position: IrValueId,
  timeout: IrValueId,
  promise: IrValueId,
): IrInstr[] {
  const buffer = b.fresh();
  return addWaiter(b, instr, { buffer, position, instrs: [nullConst(buffer)] }, timeout, promise);
}

const positionOf = (b: ObjectStaticBuilders, instr: IrInstr, waiter: IrValueId) => {
  const position = b.fresh();
  return { position, instrs: numberElement(b, instr, waiter, WAITER.position, position) };
};
/** The end of the wait of one that is in the list of all programs too. */
export const leaving =
  (b: ObjectStaticBuilders, instr: IrInstr): Outcome =>
  (waiter) =>
  (value) => {
    const { position, instrs } = positionOf(b, instr, waiter);
    return [...instrs, ...leaveList(b, position)(value)];
  };

/** Fulfils the program's promises whose waiters are woken; their number into `count`. */
function settleWoken(b: ObjectStaticBuilders, instr: IrInstr, head: IrValueId, count: IrValueId): IrInstr[] {
  const all = b.fresh();
  const isWoken = (waiter: IrValueId, result: IrValueId): IrInstr[] => {
    const { position, instrs } = positionOf(b, instr, waiter);
    return [...instrs, realmCall("js.object.shared-waiter-woken", [position], result)];
  };
  return [numberConst(Infinity, all), ...settleWaiters(b, instr, head, isWoken, all, leaving(b, instr), count)];
}

/** Wakes the first waiters of any program at `element`, at most `limit`; their number into `count`. */
export function notifyPrograms(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { typedArray, index }: WaitedElement,
  limit: IrValueId,
  count: IrValueId,
): IrInstr[] {
  const notify = realmCall("js.object.shared-element-notify", [typedArray, index, limit], count);
  if (!mayHoldWaiters(b.program)) return [notify];
  const head = b.fresh();
  return [notify, ...agentHead(b, instr, head), ...settleWoken(b, instr, head, b.fresh())];
}

/**
 * `jobs`, the queued ones, then the promises whose waiters are woken or have reached their deadline, until there are none
 * of either. In between the thread sleeps to the earliest deadline, as long as there is one.
 */
export function drainSharedJobs(b: ObjectStaticBuilders, instr: IrInstr, jobs: IrInstr[]): IrInstr[] {
  if (!mayHoldWaiters(b.program)) return jobs;
  const [head, mail, count, zero, someWoken, now, deadline, isDue] = Array.from({ length: 8 }, b.fresh);
  const [one, infinity, ends, goesOn, isIdle, rests, rest, again] = Array.from({ length: 8 }, b.fresh);
  return [
    repeatWhile(again!, [
      ...jobs,
      ...agentHead(b, instr, head!),
      realmCall("js.object.shared-mail", [], mail!),
      ...settleWoken(b, instr, head!, count!),
      numberConst(0, zero!),
      booleanOf("f64.lt", zero!, count!, someWoken!),
      ...readNow(b, instr, head!, now!),
      ...earliestDeadline(b, instr, head!, deadline!),
      booleanOf("f64.le", deadline!, now!, isDue!),
      numberConst(1, one!),
      statementIf(
        isDue!,
        settleWaiters(b, instr, head!, isEarliest(b, instr, deadline!), one!, leaving(b, instr), b.fresh()),
      ),
      numberConst(Infinity, infinity!),
      booleanOf("f64.lt", deadline!, infinity!, ends!),
      booleanOf("i32.or", someWoken!, isDue!, goesOn!),
      negated(goesOn!, isIdle!),
      booleanOf("i32.and", isIdle!, ends!, rests!),
      difference(deadline!, now!, rest!),
      statementIf(rests!, [realmCall("js.object.shared-mail-wait", [mail!, rest!])]),
      booleanOf("i32.or", goesOn!, ends!, again!),
    ]),
  ];
}

/** `__js2wasm_shared_buffer_name(buffer)`: a Number that names the bytes of a SharedArrayBuffer in every program. */
export function sharedBufferName(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [buffer] = instr.args as [IrValueId];
  const named: Arm = (r) => {
    const name = b.fresh();
    return [realmCall("js.object.shared-buffer-name", [buffer], name), b.intrinsic(instr, "js.number.box", [name], r)];
  };
  const message = "Only a SharedArrayBuffer has a name";
  const kinds = b.kinds.kindsOf(buffer);
  return requireBrand(b, instr, buffer, kinds, REALM_BRAND.sharedArrayBuffer, message, named, instr.result!);
}

/** `__js2wasm_shared_buffer_named(name)`: a SharedArrayBuffer on those bytes. */
export function sharedBufferNamed(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const name = b.fresh();
  return [
    ...b.toNumber(instr, instr.args[0]!, name),
    realmCall("js.object.shared-buffer-named", [name], instr.result!),
  ];
}

/** `__js2wasm_ask_threads(question, thread, value)`: the Number that the host of the threads answers (`thread-host.ts`). */
export function askThreads(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [question, thread, value, answer] = Array.from({ length: 4 }, b.fresh);
  const numbers = [question!, thread!, value!];
  return [
    ...numbers.flatMap((number, index) => b.toNumber(instr, instr.args[index]!, number)),
    realmCall(THREAD_HOST_CONTRACT, numbers, answer!),
    b.intrinsic(instr, "js.number.box", [answer!], instr.result!),
  ];
}
