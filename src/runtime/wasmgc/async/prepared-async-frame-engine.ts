// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import { assertNativePromiseShape, createNativePromiseShape } from "../promise/promise-layout.js";
import {
  assertSameBinding,
  bindFrame,
  callFor,
  constant,
  emitFrameDispatch,
  frameAccess,
  get,
  newFrame,
  physicalIndex,
  preflightFrameLayout,
  preflightFramePlan,
  set,
  type FrameKind,
} from "../frame/prepared-frame-dispatch.js";
import { defaultSpillInstr } from "./frame-defaults.js";
import { buildNativeAwaitClassification } from "./native-await.js";
import type {
  PreparedFrameAwait,
  PreparedFrameFunction,
  PreparedFrameOutput,
  PreparedFramePlan,
  PreparedFrameResources,
  PreparedFrameRuntime,
} from "./prepared-async-frame-types.js";

const empty = { kind: "empty" } as const;
const ext = { kind: "externref" } as const;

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
  if (new Set([r.entry.target, r.resume.target, r.fulfillStep.target, r.rejectStep.target]).size !== 4) {
    throw new Error("prepared frame machinery aliases another allocated function");
  }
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
  const call = callFor(bound);
  const { field, store } = frameAccess(bound.frame);
  return {
    scratch: [
      { name: "result", type: promiseType },
      { name: "awaited", type: ext },
      { name: "pending", type: promiseType },
      { name: "suspended", type: { kind: "i32" } },
    ],
    bind({ scratch: [result, awaited, pending, suspended], reason }) {
      const reject: Instr[] = [get(result), get(reason), call(rt.reject), { op: "drop" }, { op: "return" }];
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
  const call = callFor(bound);
  const { store } = frameAccess(bound.frame);
  const { operations, conversions, undefinedSource } = r;
  const step = (rejected: boolean): PreparedFrameOutput["fulfillStep"] => ({
    locals: [{ name: "frame", type: frameType }],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: bound.frame },
      set(2),
      get(2),
      get(1),
      store(1),
      ...(rejected ? [get(2), get(1), store(4), get(2), constant(2), store(2)] : []),
      get(2),
      call(r.resume),
      { op: "ref.null.extern" },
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
    resume: emitFrameDispatch(
      plan,
      { operations, conversions, undefinedSource, frame: bound.frame, tag: bound.tag, call, resumeParams: 1 },
      promiseFrameKind(r, bound, promiseType),
    ),
    fulfillStep: step(false),
    rejectStep: step(true),
  };
  // Include both step builders in the detached-emission interval. No resolver
  // or operation is called after the final authority check.
  assertAllocatorUnchanged(plan, r, bound);
  return output;
}

function entryBody(plan: PreparedFramePlan, r: PreparedFrameResources, bound: BoundPromiseFrame): Instr[] {
  const call = callFor(bound);
  const paramCount = plan.values.filter((v) => v.param !== undefined).length;
  const entryBody: Instr[] =
    r.runtime.kind === "host"
      ? [call(r.runtime.create)]
      : [
          ...createNativePromiseShape().fields.map((field) => defaultSpillInstr(field.type)),
          { op: "struct.new", typeIdx: bound.promise },
        ];
  entryBody.push(
    set(paramCount),
    ...newFrame(plan, r, bound.frame, new Map([[r.resultField, get(paramCount)]])),
    set(paramCount + 1),
    get(paramCount + 1),
    call(r.resume),
    get(paramCount),
  );
  if (r.runtime.kind === "native") entryBody.push({ op: "extern.convert_any" });
  entryBody.push({ op: "return" });
  return entryBody;
}

function assertAllocatorUnchanged(plan: PreparedFramePlan, r: PreparedFrameResources, bound: BoundPromiseFrame): void {
  preflightPreparedFrame(plan, r);
  const after = resources(r);
  assertSameBinding(bound, after);
  if (after.promise !== bound.promise || after.reaction !== bound.reaction)
    throw new Error("prepared frame allocator changed during emission");
  r.assertCurrent();
}

function suspendHost(
  rt: Extract<PreparedFrameRuntime, { kind: "host" }>,
  call: (h: PreparedFrameFunction) => Instr,
  awaited: number,
  pending: number,
  park: readonly Instr[],
): Instr[] {
  return [
    get(awaited),
    call(rt.resolve),
    set(pending),
    ...park,
    get(pending),
    ...[rt.fulfillCallback.id, rt.rejectCallback.id].flatMap((id): Instr[] => [
      constant(id),
      get(0),
      { op: "extern.convert_any" },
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
  park: readonly Instr[],
): Instr[] {
  return [
    ...buildNativeAwaitClassification({
      alwaysAsync: true,
      thenableAdoption: {
        resolveValueFuncIdx: bound.functionIndex(rt.resolveValue),
        newPendingPromise: [
          ...createNativePromiseShape().fields.map((field) =>
            field.name === "$handled" ? constant(1) : defaultSpillInstr(field.type),
          ),
          { op: "struct.new", typeIdx: bound.promise },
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
      setThrowMode: [get(0), constant(2), { op: "struct.set", typeIdx: bound.frame, fieldIdx: 2 }],
    }),
    ...park,
    get(suspended),
    constant(1),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(pending),
        { op: "ref.func", funcIdx: bound.functionIndex(r.fulfillStep) },
        get(0),
        { op: "extern.convert_any" },
        { op: "ref.func", funcIdx: bound.functionIndex(r.rejectStep) },
        get(0),
        { op: "extern.convert_any" },
        get(pending),
        { op: "struct.get", typeIdx: bound.promise, fieldIdx: 2 },
        { op: "struct.new", typeIdx: bound.reaction },
        { op: "extern.convert_any" },
        { op: "struct.set", typeIdx: bound.promise, fieldIdx: 2 },
      ],
    },
    { op: "return" },
  ];
}
