// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  planPreparedNativeAsyncFrame,
  type PreparedNativeAsyncFrameInput,
} from "../../../ir/program/prepared-native-async-frame-plan.js";
import type { PreparedNativeAsyncFramePlan } from "../../../ir/program/prepared-async-frame-contracts.js";
import type {
  PhysicalModuleReservations,
  FunctionReservation,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { assertNativePromiseShape } from "../../../runtime/wasmgc/promise/promise-layout.js";
import { emitPreparedIrAsyncFrame } from "../async/prepared-async-frame-adapter.js";
import { reservePreparedFrameLayout } from "./prepared-frame-layout.js";
import type { NativeFrameBindings } from "./native-frame-bindings.js";
import {
  bindNativeFrame,
  fail,
  type NativeFrameCommonDependencies,
  type NativeFrameOwner,
} from "./native-frame-resources.js";
import type { PreparedAsyncFrameReservations } from "./prepared-async-frame.js";

const ext = { kind: "externref" } as const;
export interface NativeFrameDependencies extends NativeFrameCommonDependencies {
  readonly promise: TypeReservation;
  readonly reaction: TypeReservation;
  readonly enqueue: FunctionReservation;
  readonly resolveValue: FunctionReservation;
  readonly reject: FunctionReservation;
  readonly markHandled:
    | { readonly kind: "not-required" }
    | { readonly kind: "function"; readonly target: FunctionReservation };
}
const owners = new WeakMap<
  PreparedAsyncFrameReservations,
  NativeFrameOwner<PreparedNativeAsyncFramePlan> & { readonly promise: TypeReservation }
>();

/** The frame fields with the Promise result field carried by the actual native Promise struct. */
function promiseFields(plan: PreparedNativeAsyncFramePlan, promise: TypeReservation) {
  return plan.frame.fields.map((field) => ({
    ...field,
    type: field.type.kind === "native-promise" ? { kind: "ref" as const, typeIdx: promise.typeIndex } : field.type,
  }));
}

/** Reserve the source-owned frame using the actual native Promise carrier. */
export function reservePreparedNativeAsyncFrame(
  tx: PhysicalModuleReservations,
  input: PreparedNativeAsyncFrameInput,
  entry: FunctionReservation,
  promise: TypeReservation,
): PreparedAsyncFrameReservations {
  const outcome = planPreparedNativeAsyncFrame(input);
  if (outcome.kind !== "planned") return fail(outcome.detail);
  tx.assertTypeReservation(promise);
  if (promise.object.kind !== "struct") return fail("expected native Promise struct");
  assertNativePromiseShape(promise.object);
  const plan = outcome.plan;
  const frame = { ...plan.frame, fields: promiseFields(plan, promise) };
  const reserved = reservePreparedFrameLayout(tx, { ...plan, frame }, entry, "async-function");
  owners.set(reserved, { tx, input, plan, promise });
  return reserved;
}

/** The Promise runtime of the frame, after its reaction layout is checked. */
function bindPromiseRuntime(bindings: NativeFrameBindings, d: NativeFrameDependencies) {
  if (!d.resolveValue) fail("missing PromiseResolve dependency");
  const reaction = bindings.struct(d.reaction);
  if (
    reaction.target.fields.length !== 5 ||
    reaction.target.fields.some(
      (field, index) => field.mutable || field.type.kind !== (index === 0 || index === 2 ? "funcref" : "externref"),
    )
  )
    fail("wrong native reaction layout");
  const promiseRef = { kind: "ref", typeIdx: d.promise.typeIndex } as const;
  return {
    kind: "native" as const,
    promise: bindings.struct(d.promise),
    reaction,
    enqueue: bindings.function(d.enqueue, [{ kind: "funcref" }, ext, ext], []),
    resolveValue: bindings.function(d.resolveValue, [promiseRef, ext], [ext]),
    reject: bindings.function(d.reject, [promiseRef, ext], [ext]),
    markHandled:
      d.markHandled.kind === "not-required"
        ? d.markHandled
        : { kind: "function" as const, target: bindings.function(d.markHandled.target, [promiseRef], []) },
  };
}

/** The Promise tokens a fill captured; the returned check fails once any of them changes. */
function retainPromiseAssociations(d: NativeFrameDependencies): () => void {
  const tokens = (): readonly unknown[] => [
    d.promise,
    d.reaction,
    d.enqueue,
    d.resolveValue,
    d.reject,
    d.markHandled,
    d.markHandled.kind === "function" ? d.markHandled.target : undefined,
  ];
  const associations = tokens();
  return () => {
    if (tokens().some((token, i) => token !== associations[i])) fail("changed dependency association");
  };
}

/** Detached emission and complete revalidation precede publication of all four bodies. */
export function fillPreparedNativeAsyncFrame(
  tx: PhysicalModuleReservations,
  reserved: PreparedAsyncFrameReservations,
  d: NativeFrameDependencies,
): void {
  const owner = owners.get(reserved);
  if (owner?.promise !== d.promise) fail("foreign frame reservations");
  const assertPromiseAssociations = retainPromiseAssociations(d);
  const accepted = {
    ...d,
    assertAccepted() {
      d.assertAccepted();
      assertPromiseAssociations();
    },
  };
  const bound = bindNativeFrame<"async-function", PreparedNativeAsyncFramePlan>(tx, reserved, owner, accepted, {
    replan: planPreparedNativeAsyncFrame,
    fields: (plan) => promiseFields(plan, d.promise),
  });
  const output = emitPreparedIrAsyncFrame(bound.fn, bound.runtime, {
    ...bound.resources,
    ...bound.functions,
    resultField: owner.plan.resultField,
    runtime: bindPromiseRuntime(bound.bindings, d),
  });
  bound.publish(output);
  tx.declareFunctionReference(reserved.fulfillStep);
  tx.declareFunctionReference(reserved.rejectStep);
}
