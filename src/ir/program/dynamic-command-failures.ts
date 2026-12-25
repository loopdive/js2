// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9157) What ends a command in failure although its own code goes on, as in node: a rejected promise that nothing
 * reacted to once the jobs have run (HostPromiseRejectionTracker, §27.2.1.9), and a module whose `await` nothing can
 * settle. A program that its host enters again throws the rejection to it; in any other both are for the host to judge.
 *
 * The agent's head holds the rejected promises, the last one first: each record names the one before. A reaction of a
 * promise that is rejected already joins its list of reactions, which is otherwise empty, so whether somebody reacted
 * is asked only when the jobs have run.
 */
import { HOST_EXIT, STREAM } from "../../shared/contracts/host-io.js";
import { PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { HEAD, agentHead, holdsRejections } from "./dynamic-agent-head.js";
import { printLine } from "./dynamic-console-line.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, argumentOf, realmCall, setElement, vectorOf } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanOf, nullConst, numberConst, statementIf } from "./dynamic-value-types.js";

const REJECTION = Object.freeze({ before: 0, promise: 1 } as const);
/** node's exit status for a module that still waits when nothing is left to run. */
const UNSETTLED_AWAIT = 13;

/** Notes that `promise` was rejected while it held `count` reactions. */
export function noteRejection(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  promise: IrValueId,
  count: IrValueId,
): IrInstr[] {
  if (!holdsRejections(b.program.objects)) return [];
  const [none, unhandled, head, rejection] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const before = argumentOf(b, head, HEAD.rejection);
  return [
    numberConst(0, none),
    booleanOf("f64.eq", count, none, unhandled),
    statementIf(unhandled, [
      ...agentHead(b, instr, head),
      ...before.instrs,
      ...vectorOf(b, [before.value, promise], rejection),
      ...setElement(b, head, HEAD.rejection, rejection),
    ]),
  ];
}

/** Notes that `reaction` handles the settled `promise`, which is in the f64 `state`. */
export function noteReaction(
  b: ObjectStaticBuilders,
  promise: IrValueId,
  state: IrValueId,
  reaction: IrValueId,
): IrInstr[] {
  if (!holdsRejections(b.program.objects)) return [];
  const [rejected, isRejected] = [b.fresh(), b.fresh()];
  return [
    numberConst(PROMISE_STATE.rejected, rejected),
    booleanOf("f64.eq", state, rejected, isRejected),
    statementIf(isRejected, [realmCall("js.object.promise-react", [promise, reaction])]),
  ];
}

/** Whether nothing reacted to the rejected `promise`, into `result`. */
function isUnhandled(b: ObjectStaticBuilders, promise: IrValueId, result: IrValueId): IrInstr[] {
  const [rejected, reason, reactions, count, zero] = Array.from({ length: 5 }, b.fresh);
  return [
    // Settled again as it is, the promise answers the reactions it holds.
    numberConst(PROMISE_STATE.rejected, rejected!),
    realmCall("js.object.promise-result", [promise], reason!),
    realmCall("js.object.promise-settle", [promise, rejected!, reason!], reactions!),
    argumentCount(reactions!, count!),
    numberConst(0, zero!),
    booleanOf("f64.eq", count!, zero!, result),
  ];
}

/** Whether `value` is one, into `result`. */
const isPresent = (b: ObjectStaticBuilders, value: IrValueId, result: IrValueId): IrInstr[] => {
  const absent = b.fresh();
  return [
    { kind: "unary", op: "ref.is_null", rand: value, result: absent, resultType: BOOLEAN },
    { kind: "unary", op: "i32.eqz", rand: absent, result, resultType: BOOLEAN },
  ];
};

/**
 * The first promise in the list in `head` that nothing reacted to into `first`; from now on it counts as handled. Without
 * one (null) the list is empty afterwards.
 */
function takeUnhandled(b: ObjectStaticBuilders, head: IrValueId, first: IrValueId): IrInstr[] {
  const [place, found] = [b.slot("rejection", VALUE), b.slot("unhandled rejection", VALUE)];
  const [none, current, more, rejection, unhandled, present] = Array.from({ length: 6 }, b.fresh);
  const last = argumentOf(b, head, HEAD.rejection);
  const promise = argumentOf(b, rejection!, REJECTION.promise);
  const before = argumentOf(b, rejection!, REJECTION.before);
  const markHandled = (rejected: IrValueId): IrInstr => realmCall("js.object.promise-react", [rejected, none!]);
  return [
    ...last.instrs,
    writeSlot(place, last.value),
    nullConst(none!),
    writeSlot(found, none!),
    {
      kind: "while.loop",
      cond: [readSlot(place, current!, CARRIER), ...isPresent(b, current!, more!)],
      condValue: more!,
      body: [
        readSlot(place, rejection!, CARRIER),
        ...promise.instrs,
        ...before.instrs,
        ...isUnhandled(b, promise.value, unhandled!),
        // The question took the reactions of a handled one.
        statementIf(unhandled!, [writeSlot(found, promise.value)], [markHandled(promise.value)]),
        writeSlot(place, before.value),
      ],
      result: null,
      resultType: null,
    },
    readSlot(found, first, CARRIER),
    ...isPresent(b, first, present!),
    statementIf(present!, [markHandled(first)], setElement(b, head, HEAD.rejection, none!)),
  ];
}

/** Once the jobs have run: throws the reason of the first promise that was rejected and that nothing reacted to. */
export function throwUnhandledRejection(b: ObjectStaticBuilders, instr: IrInstr): IrInstr[] {
  if (!holdsRejections(b.program.objects)) return [];
  const [head, first, present, reason] = Array.from({ length: 4 }, b.fresh);
  return [
    ...agentHead(b, instr, head!),
    ...takeUnhandled(b, head!, first!),
    ...isPresent(b, first!, present!),
    statementIf(present!, [
      realmCall("js.object.promise-result", [first!], reason!),
      { kind: "throw", value: reason!, result: null, resultType: null },
    ]),
  ];
}

/** Ends a command whose entry module still waits when nothing is left to run. */
export function endUnsettled(b: ObjectStaticBuilders): IrInstr[] {
  if (!b.program.objects.isCommand) return [];
  const [warning, status] = [b.fresh(), b.fresh()];
  return [
    b.text("Warning: Detected unsettled top-level await\n", warning),
    ...printLine(b, STREAM.error, warning),
    numberConst(UNSETTLED_AWAIT, status),
    realmCall(HOST_EXIT, [status], b.fresh()),
  ];
}
