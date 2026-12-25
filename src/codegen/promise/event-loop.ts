// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2632, #8917) The event loop of a WASI command, over the microtask queue, the timer table and the clock of
 * `async-scheduler.ts`. One turn waits for the next timer or for fd 0, runs one callback and then the microtasks, as
 * node does. `_start` turns the loop until nothing is left to wait for; an `await` that no engine suspends turns it until
 * its promise has settled.
 */
import type { Instr } from "../../ir/types.js";
import {
  type AsyncSchedulerState,
  type CodegenContextWithScheduler,
  I64_MAX,
  PROMISE_STATE_PENDING,
  ensureMicrotaskQueue,
  getOrInitState,
  getOrRegisterPromiseType,
} from "../async-scheduler.js";
import type { CodegenContext } from "../context/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "../func-space.js";
import { addFuncType } from "../registry/types.js";
import { ensureUnhandledRejectionTracking } from "../unhandled-rejection.js";

const NEXT = 0;

/** Registers `__event_loop_turn` and `__run_event_loop`, once `state` holds all that they call. */
export function registerEventLoop(ctx: CodegenContext, state: AsyncSchedulerState): void {
  ensureUnhandledRejectionTracking(ctx);
  state.eventLoopTurnFuncIdx = mintDefinedFunc(ctx);
  pushDefinedFunc(ctx, state.eventLoopTurnFuncIdx, {
    name: "__event_loop_turn",
    typeIdx: addFuncType(ctx, [], [{ kind: "i32" }], "$__event_loop_turn_type"),
    locals: [{ name: "$next", type: { kind: "i64" } }],
    body: buildTurn(state, ctx.funcMap.get("__wasi_sleep_ms")),
    exported: false,
  });
  state.runLoopFuncIdx = mintDefinedFunc(ctx);
  pushDefinedFunc(ctx, state.runLoopFuncIdx, {
    name: "__run_event_loop",
    typeIdx: addFuncType(ctx, [], [], "$__run_event_loop_type"),
    locals: [],
    body: [
      { op: "call", funcIdx: state.drainFuncIdx },
      { op: "call", funcIdx: state.reportUnhandledFuncIdx },
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          { op: "call", funcIdx: state.eventLoopTurnFuncIdx },
          { op: "call", funcIdx: state.reportUnhandledFuncIdx },
          { op: "br_if", depth: 0 },
        ],
      },
    ],
    exported: false,
  });
  ctx.funcMap.set("__run_event_loop", state.runLoopFuncIdx);
}

/** What `_start` does once the program's own code has run. */
export function buildEventLoopOfStart(ctx: CodegenContext): Instr[] {
  const state = getOrInitState(ctx as CodegenContextWithScheduler);
  if (state.timerHeapRegistered) return [{ op: "call", funcIdx: state.runLoopFuncIdx }];
  return [state.drainFuncIdx, state.reportUnhandledFuncIdx]
    .filter((funcIdx) => funcIdx >= 0)
    .map((funcIdx) => ({ op: "call", funcIdx }));
}

/**
 * Runs what is queued, and then the loop, until the `$Promise` that `promise` pushes has settled or no work is left.
 * Rejections are reported on the way only at the top level: elsewhere a caller that node would have resumed by then
 * may still handle them.
 */
export function buildSettlementWait(ctx: CodegenContext, promise: readonly Instr[], isTopLevel: boolean): Instr[] {
  ensureMicrotaskQueue(ctx);
  ensureUnhandledRejectionTracking(ctx);
  const state = getOrInitState(ctx as CodegenContextWithScheduler);
  const isPending: Instr[] = [
    ...promise,
    { op: "struct.get", typeIdx: getOrRegisterPromiseType(ctx), fieldIdx: 0 },
    { op: "i32.const", value: PROMISE_STATE_PENDING },
    { op: "i32.eq" },
  ];
  const report: Instr[] = isTopLevel ? [{ op: "call", funcIdx: state.reportUnhandledFuncIdx }] : [];
  const turns: Instr[] = [
    {
      op: "loop",
      blockType: { kind: "empty" },
      body: [
        ...isPending,
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [{ op: "call", funcIdx: state.eventLoopTurnFuncIdx }, ...report, { op: "br_if", depth: 1 }],
        },
      ],
    },
  ];
  // Node ends a program whose top-level `await` nothing can settle with exit code 13.
  const giveUp: Instr[] =
    isTopLevel && ctx.wasiProcExitIdx >= 0
      ? [
          ...isPending,
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "i32.const", value: 13 },
              { op: "call", funcIdx: ctx.wasiProcExitIdx },
            ],
          },
        ]
      : [];
  // An `await` lets the queued microtasks go first even when its promise has settled.
  return [
    { op: "call", funcIdx: state.drainFuncIdx },
    ...report,
    ...(state.timerHeapRegistered ? turns : []),
    ...giveUp,
  ];
}

/** `() -> i32`: 0 when there is nothing to wait for, and else 1 after one callback and the microtasks behind it. */
function buildTurn(state: AsyncSchedulerState, sleepMsIdx: number | undefined): Instr[] {
  const hasTimer: Instr[] = [{ op: "local.get", index: NEXT }, { op: "i64.const", value: I64_MAX }, { op: "i64.ne" }];
  const isWaiting: Instr[] = state.stdinReactor
    ? [...hasTimer, { op: "global.get", index: state.stdinFdActiveGlobalIdx }, { op: "i32.or" }]
    : hasTimer;
  return [
    { op: "call", funcIdx: state.timerPeekDeadlineFuncIdx },
    { op: "local.set", index: NEXT },
    ...isWaiting,
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 0 }, { op: "return" }] },
    ...(state.stdinReactor ? waitForStdinOrTimer(state) : waitForTimer(state, sleepMsIdx)),
    { op: "local.get", index: NEXT },
    { op: "call", funcIdx: state.runLoopNowFuncIdx },
    { op: "i64.le_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: NEXT },
        { op: "call", funcIdx: state.timerFireDueFuncIdx },
      ],
    },
    { op: "call", funcIdx: state.drainFuncIdx },
    { op: "i32.const", value: 1 },
  ];
}

function waitForTimer(state: AsyncSchedulerState, sleepMsIdx: number | undefined): Instr[] {
  if (sleepMsIdx === undefined) return [];
  const wait: Instr[] = [
    { op: "local.get", index: NEXT },
    { op: "call", funcIdx: state.runLoopNowFuncIdx },
    { op: "i64.sub" },
  ];
  return [
    ...wait,
    { op: "i64.const", value: 0n },
    { op: "i64.gt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        // Rounded up to whole milliseconds, so that the timer is due afterwards.
        ...wait,
        { op: "i64.const", value: 999999n },
        { op: "i64.add" },
        { op: "i64.const", value: 1000000n },
        { op: "i64.div_s" },
        { op: "i32.wrap_i64" },
        { op: "call", funcIdx: sleepMsIdx },
      ],
    },
  ];
}

/** Also reads what fd 0 has, and lets the `process.stdin` stream (#2632), if there is one, hand it on. */
function waitForStdinOrTimer(state: AsyncSchedulerState): Instr[] {
  const pump: Instr[] =
    state.stdinReaderHookGlobalIdx < 0
      ? []
      : [
          { op: "global.get", index: state.stdinReaderHookGlobalIdx },
          { op: "ref.is_null" },
          { op: "i32.eqz" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "global.get", index: state.stdinReaderCapGlobalIdx },
              { op: "ref.null.extern" },
              { op: "global.get", index: state.stdinReaderHookGlobalIdx },
              { op: "ref.as_non_null" },
              { op: "call_ref", typeIdx: state.microtaskFuncTypeIdx },
              { op: "drop" },
            ],
          },
        ];
  return [
    { op: "local.get", index: NEXT },
    { op: "call", funcIdx: state.runLoopNowFuncIdx },
    { op: "call", funcIdx: state.pollFd0OrClockFuncIdx },
    { op: "drop" },
    { op: "global.get", index: state.stdinFdActiveGlobalIdx },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "call", funcIdx: state.stdinDrainFuncIdx }, { op: "drop" }],
    },
    ...pump,
  ];
}
