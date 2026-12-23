// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { assertNativePromiseShape, createNativePromiseShape } from "../promise/promise-layout.js";
import {
  assertDistinctMachinery,
  assertEmissionUnchanged,
  bindFrame,
  constant,
  emitFrameDispatch,
  get,
  newFrame,
  physicalIndex,
  preflightFrameLayout,
  preflightFramePlan,
  set,
  THROW_MODE,
  whenEquals,
  type FrameKind,
} from "../frame/prepared-frame-dispatch.js";
import { defaultSpillInstr } from "../frame/frame-defaults.js";
import { ext } from "../../../shared/contracts/frame-auxiliaries.js";
import { buildNativeAwaitClassification } from "./native-await.js";
import type {
  PreparedFrameAwait,
  PreparedFrameFunction,
  PreparedFrameOutput,
  PreparedFramePlan,
  PreparedFrameResources,
  PreparedFrameRuntime,
} from "./prepared-async-frame-types.js";

function resources(r: PreparedFrameResources) {
  const rt = r.runtime;
  const funcs = [r.entry, r.resume, r.fulfillStep, r.rejectStep, rt.reject, ...r.operations];
  if (rt.kind === "host") funcs.push(rt.fulfill, rt.create, rt.resolve, rt.react, rt.wrap, rt.caught);
  else {
    if (!rt.resolveValue) throw new Error("prepared native frame requires PromiseResolve");
    funcs.push(rt.resolveValue, rt.enqueue, ...(rt.markHandled.kind === "function" ? [rt.markHandled.target] : []));
  }
  return {
    ...bindFrame(r, funcs),
    promise: rt.kind === "native" ? physicalIndex(rt.promise.target, r.allocator.type(rt.promise)) : -1,
    reaction: rt.kind === "native" ? physicalIndex(rt.reaction.target, r.allocator.type(rt.reaction)) : -1,
  };
}
type BoundPromiseFrame = ReturnType<typeof resources>;

/** No allocations or published function bodies on either side of this check. */
export function preflightPreparedFrame(plan: PreparedFramePlan, r: PreparedFrameResources): void {
  preflightFramePlan(plan, r);
  const { promise } = resources(r);
  if (r.runtime.kind === "native") assertNativePromiseShape(r.runtime.promise.target);
  const carrier = r.frame.target.fields[r.resultField]?.type;
  if (
    r.runtime.kind === "host" ? carrier?.kind !== "externref" : carrier?.kind !== "ref" || carrier.typeIdx !== promise
  ) {
    throw new Error("prepared frame has the wrong Promise result carrier");
  }
  assertDistinctMachinery([r.entry, r.resume, r.fulfillStep, r.rejectStep]);
  if (r.runtime.kind === "host") {
    const { fulfillCallback: yes, rejectCallback: no } = r.runtime;
    if (
      yes.target.target !== r.fulfillStep.target ||
      no.target.target !== r.rejectStep.target ||
      yes.id === no.id ||
      !Number.isInteger(yes.id) ||
      !Number.isInteger(no.id) ||
      yes.id < 0 ||
      no.id < 0
    ) {
      throw new Error("prepared frame callback publication does not match reserved steps");
    }
  }
  preflightFrameLayout(plan, r, [r.resultField]);
}

/** The Promise half of the async resume: the result carrier, the settle calls and the await reaction. */
function promiseFrameKind(
  r: PreparedFrameResources,
  bound: BoundPromiseFrame,
  promiseType: ValType,
): FrameKind<PreparedFrameAwait> {
  const rt = r.runtime;
  const { call, field, store } = bound;
  return {
    scratch: [
      { name: "result", type: promiseType },
      { name: "awaited", type: ext },
      { name: "pending", type: promiseType },
      { name: "suspended", type: { kind: "i32" } },
    ],
    bind({ scratch: [result, awaited, pending, suspended], reason }) {
      const reject: NeutralInstr[] = [get(result), get(reason), call(rt.reject), { op: "drop" }, { op: "return" }];
      return {
        cell: { read: [get(0), field(0)], write: (id) => [get(0), constant(id), store(0)] },
        prologue: [
          get(0),
          field(r.resultField),
          set(result),
          // Wasm definite assignment cannot infer that suspended=1 implies a classified
          // native Promise. Seed the scratch reference before entering dispatch; await
          // classification replaces it before any pending reaction is installed.
          ...(rt.kind === "native" ? [get(result), set(pending)] : []),
        ],
        reject,
        catches: rt.kind === "host" ? [{ kind: "catch_all", body: [call(rt.caught), set(reason), ...reject] }] : [],
        suspend(term, e, park) {
          term.awaited(e);
          e.body.push(
            set(awaited),
            ...(rt.kind === "host"
              ? suspendHost(rt, call, awaited, pending, park)
              : suspendNative(rt, r, bound, awaited, pending, suspended, park)),
          );
        },
        resolve(value, e) {
          e.body.push(get(result));
          value(e);
          e.body.push(call(rt.kind === "native" ? rt.resolveValue : rt.fulfill), { op: "drop" }, { op: "return" });
        },
      };
    },
  };
}

/**
 * Emit the accepted entry/resume algorithm into detached outputs. The caller
 * publishes all four bodies only after this returns; resource loss is fatal.
 * Runtime helpers and recursive types must already have allocator owners.
 */
export function emitPreparedFrame(plan: PreparedFramePlan, r: PreparedFrameResources): PreparedFrameOutput {
  preflightPreparedFrame(plan, r);
  const bound = resources(r);
  const frameType: ValType = { kind: "ref", typeIdx: bound.frame };
  const promiseType: ValType = r.runtime.kind === "host" ? ext : { kind: "ref", typeIdx: bound.promise };
  const { call, store } = bound;
  const step = (rejected: boolean): PreparedFrameOutput["fulfillStep"] => ({
    locals: [{ name: "frame", type: frameType }],
    body: [
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: bound.frame },
      set(2),
      get(2),
      get(1),
      store(1),
      ...(rejected ? [get(2), get(1), store(4), get(2), constant(THROW_MODE), store(2)] : []),
      get(2),
      call(r.resume),
      { op: "value.null" },
    ],
  });
  const output: PreparedFrameOutput = {
    entry: {
      locals: [
        { name: "promise", type: promiseType },
        { name: "frame", type: frameType },
      ],
      body: entryBody(plan, r, bound),
    },
    resume: emitFrameDispatch(plan, r, bound, 1, promiseFrameKind(r, bound, promiseType)),
    fulfillStep: step(false),
    rejectStep: step(true),
  };
  // Include both step builders in the detached-emission interval. No resolver
  // or operation is called after the final authority check.
  assertAllocatorUnchanged(plan, r, bound);
  return output;
}

function entryBody(plan: PreparedFramePlan, r: PreparedFrameResources, bound: BoundPromiseFrame): NeutralInstr[] {
  const { call } = bound;
  const paramCount = plan.values.filter((v) => v.param !== undefined).length;
  const entryBody: NeutralInstr[] =
    r.runtime.kind === "host"
      ? [call(r.runtime.create)]
      : [
          ...createNativePromiseShape().fields.map((field) => defaultSpillInstr(field.type)),
          { op: "record.new", type: bound.promise },
        ];
  entryBody.push(
    set(paramCount),
    ...newFrame(plan, r, bound.frame, new Map([[r.resultField, get(paramCount)]])),
    set(paramCount + 1),
    get(paramCount + 1),
    call(r.resume),
    get(paramCount),
  );
  if (r.runtime.kind === "native") entryBody.push({ op: "value.from_object" });
  entryBody.push({ op: "return" });
  return entryBody;
}

function assertAllocatorUnchanged(plan: PreparedFramePlan, r: PreparedFrameResources, bound: BoundPromiseFrame): void {
  const after = assertEmissionUnchanged(r, bound, () => {
    preflightPreparedFrame(plan, r);
    return resources(r);
  });
  if (after.promise !== bound.promise || after.reaction !== bound.reaction)
    throw new Error("prepared frame allocator changed during emission");
}

function suspendHost(
  rt: Extract<PreparedFrameRuntime, { kind: "host" }>,
  call: (h: PreparedFrameFunction) => NeutralInstr,
  awaited: number,
  pending: number,
  park: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    get(awaited),
    call(rt.resolve),
    set(pending),
    ...park,
    get(pending),
    ...[rt.fulfillCallback.id, rt.rejectCallback.id].flatMap((id): NeutralInstr[] => [
      constant(id),
      get(0),
      { op: "value.from_object" },
      call(rt.wrap),
    ]),
    call(rt.react),
    { op: "drop" },
    { op: "return" },
  ];
}

function suspendNative(
  rt: Extract<PreparedFrameRuntime, { kind: "native" }>,
  r: PreparedFrameResources,
  bound: BoundPromiseFrame,
  awaited: number,
  pending: number,
  suspended: number,
  park: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    ...buildNativeAwaitClassification({
      alwaysAsync: true,
      thenableAdoption: {
        resolveValueFuncIdx: bound.functionIndex(rt.resolveValue),
        newPendingPromise: [
          ...createNativePromiseShape().fields.map((field) =>
            field.name === "$handled" ? constant(1) : defaultSpillInstr(field.type),
          ),
          { op: "record.new", type: bound.promise },
        ],
      },
      awaitedLocal: awaited,
      promiseLocal: pending,
      frameLocal: 0,
      suspendedLocal: suspended,
      promiseTypeIdx: bound.promise,
      stateTypeIdx: bound.frame,
      sentField: 1,
      errorField: 4,
      enqueueFuncIdx: bound.functionIndex(rt.enqueue),
      fulfillStepFuncIdx: bound.functionIndex(r.fulfillStep),
      rejectStepFuncIdx: bound.functionIndex(r.rejectStep),
      markRejectionHandledFuncIdx: rt.markHandled.kind === "function" ? bound.functionIndex(rt.markHandled.target) : -1,
      setThrowMode: [get(0), constant(THROW_MODE), bound.store(2)],
    }),
    ...park,
    ...whenEquals([get(suspended)], 1, [
      get(pending),
      { op: "function.value", function: bound.functionIndex(r.fulfillStep) },
      get(0),
      { op: "value.from_object" },
      { op: "function.value", function: bound.functionIndex(r.rejectStep) },
      get(0),
      { op: "value.from_object" },
      get(pending),
      { op: "record.get", type: bound.promise, field: 2 },
      { op: "record.new", type: bound.reaction },
      { op: "value.from_object" },
      { op: "record.set", type: bound.promise, field: 2 },
    ]),
    { op: "return" },
  ];
}
