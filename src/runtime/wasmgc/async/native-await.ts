// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { buildPromiseReactionHandled } from "../promise/rejection-event-bodies.js";

export interface NativeAwaitClassificationOptions {
  readonly rejectionDispatchFuncIdx?: number;
  readonly alwaysAsync: boolean;
  readonly awaitedLocal: number;
  readonly promiseLocal: number;
  readonly frameLocal: number;
  readonly suspendedLocal: number;
  readonly promiseTypeIdx: number;
  readonly stateTypeIdx: number;
  readonly sentField: number;
  readonly errorField: number;
  readonly enqueueFuncIdx: number;
  readonly fulfillStepFuncIdx: number;
  readonly rejectStepFuncIdx: number;
  readonly markRejectionHandledFuncIdx: number;
  readonly setThrowMode: readonly NeutralInstr[];
  /**
   * (#6995) PromiseResolve for a non-`$Promise` operand (§27.7.5.3 Await step
   * 2): mint a pending `$Promise` and resolve it with the operand through the
   * assimilating resolve, which performs the ONE observable `Get(then)`
   * (§27.2.1.3.2 step 9) and threads the fetched function into the
   * PromiseResolveThenableJob. The fresh promise is then classified exactly
   * like an awaited `$Promise`: fulfilled (a non-thenable) delivers its value,
   * rejected (a throwing `then` getter) throws the reason into the frame,
   * pending (a callable `then`; the job is queued) suspends. Absent → the
   * operand is delivered as a plain value (pre-#6995 behaviour).
   */
  readonly thenableAdoption?: {
    readonly resolveValueFuncIdx: number;
    /** Pushes a fresh PENDING `(ref $Promise)`, already marked handled. */
    readonly newPendingPromise: readonly NeutralInstr[];
  };
}

/** Build the native Promise/plain-value classification shared by prepared awaits. */
export function buildNativeAwaitClassification(options: NativeAwaitClassificationOptions): NeutralInstr[] {
  const { alwaysAsync, awaitedLocal, promiseLocal, frameLocal, suspendedLocal, promiseTypeIdx, stateTypeIdx } = options;
  if (alwaysAsync && (options.enqueueFuncIdx < 0 || options.fulfillStepFuncIdx < 0 || options.rejectStepFuncIdx < 0)) {
    throw new Error("prepared native async await has no complete microtask-step runtime");
  }
  const settledPromiseValue: NeutralInstr[] = [
    { op: "local.get", index: promiseLocal },
    { op: "record.get", type: promiseTypeIdx, field: 1 },
  ];
  const queueStep = (funcIdx: number, value: readonly NeutralInstr[]): NeutralInstr[] => [
    { op: "function.value", function: funcIdx },
    { op: "local.get", index: frameLocal },
    { op: "value.from_object" },
    ...value,
    { op: "call", funcIdx: options.enqueueFuncIdx },
    { op: "i32.const", value: 2 },
    { op: "local.set", index: suspendedLocal },
  ];
  const deliverFromPromise: NeutralInstr[] = alwaysAsync
    ? queueStep(options.fulfillStepFuncIdx, settledPromiseValue)
    : [
        { op: "local.get", index: frameLocal },
        ...settledPromiseValue,
        { op: "record.set", type: stateTypeIdx, field: options.sentField },
      ];
  const rejectFromPromise: NeutralInstr[] = [
    ...(options.markRejectionHandledFuncIdx >= 0
      ? [
          { op: "local.get", index: promiseLocal } as NeutralInstr,
          { op: "call", funcIdx: options.markRejectionHandledFuncIdx } as NeutralInstr,
        ]
      : []),
    ...(alwaysAsync
      ? queueStep(options.rejectStepFuncIdx, settledPromiseValue)
      : [
          { op: "local.get", index: frameLocal } as NeutralInstr,
          ...settledPromiseValue,
          { op: "record.set", type: stateTypeIdx, field: options.errorField } as NeutralInstr,
          ...options.setThrowMode,
        ]),
  ];
  const markPending: NeutralInstr[] = [
    { op: "i32.const", value: 1 },
    { op: "local.set", index: suspendedLocal },
  ];
  const deliverPlain: NeutralInstr[] = alwaysAsync
    ? queueStep(options.fulfillStepFuncIdx, [{ op: "local.get", index: awaitedLocal }])
    : [
        { op: "local.get", index: frameLocal },
        { op: "local.get", index: awaitedLocal },
        { op: "record.set", type: stateTypeIdx, field: options.sentField },
      ];
  const pendingOrRejected: NeutralInstr[] = [
    { op: "local.get", index: promiseLocal },
    { op: "record.get", type: promiseTypeIdx, field: 0 },
    { op: "i32.const", value: 2 },
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: rejectFromPromise, else: markPending },
  ];
  const classifyPromiseState: NeutralInstr[] = [
    { op: "local.get", index: promiseLocal },
    { op: "record.get", type: promiseTypeIdx, field: 0 },
    { op: "i32.const", value: 1 },
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: deliverFromPromise, else: pendingOrRejected },
  ];
  const adopt = options.thenableAdoption;
  const deliverNonPromise: NeutralInstr[] =
    adopt === undefined
      ? deliverPlain
      : [
          ...adopt.newPendingPromise,
          { op: "local.set", index: promiseLocal },
          { op: "local.get", index: promiseLocal },
          { op: "local.get", index: awaitedLocal },
          { op: "call", funcIdx: adopt.resolveValueFuncIdx },
          { op: "drop" },
          ...structuredClone(classifyPromiseState),
        ];
  return [
    { op: "i32.const", value: 0 },
    { op: "local.set", index: suspendedLocal },
    { op: "local.get", index: awaitedLocal },
    { op: "value.to_object" },
    { op: "object.is", type: promiseTypeIdx },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: awaitedLocal },
        { op: "value.to_object" },
        { op: "object.as", type: promiseTypeIdx },
        { op: "local.set", index: promiseLocal },
        ...buildPromiseReactionHandled(options.rejectionDispatchFuncIdx, promiseTypeIdx, promiseLocal),
        ...classifyPromiseState,
      ],
      else: deliverNonPromise,
    },
  ];
}

/** Choose a real pending subscription or the already-queued return path. */
export function buildNativeAwaitSuspendArm(
  alwaysAsync: boolean,
  suspendedLocal: number,
  pendingArm: readonly NeutralInstr[],
  queuedArm: readonly NeutralInstr[],
): NeutralInstr[] {
  if (!alwaysAsync) return [...pendingArm];
  return [
    { op: "local.get", index: suspendedLocal },
    { op: "i32.const", value: 1 },
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: [...pendingArm], else: [...queuedArm] },
  ];
}
