// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrAsyncPlan } from "../../../ir/core/async-plan.js";
import type { FrameAuxiliaries, FrameAuxiliaryKey } from "../../../ir/program/prepared-async-frame-declarations.js";
import type {
  NativeFrameBridge,
  PreparedFrameOutcome,
  PreparedNativeAsyncFramePlan,
  PreparedNativeFrameInput,
} from "../../../ir/program/prepared-async-frame-contracts.js";
import { preparedIrDataMismatch } from "../../../ir/program/data.js";
import { FRAME_AUXILIARIES } from "../../../shared/contracts/frame-auxiliaries.js";
import { assertPreparedIrAsyncRuntimeCurrent } from "../../../ir/runtime/async-attachment.js";
import type { CurrentPreparedIrAsyncRuntime, PreparedIrFunction } from "../../../ir/runtime/contracts/prepared.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type {
  PhysicalModuleReservations,
  FunctionReservation,
  TagReservation,
} from "../../../wasm/physical/module-reservations.js";
import type {
  PreparedFrameCommonResources,
  PreparedFrameFunction,
  PreparedFrameHandle,
  PreparedIrFrameMapping,
} from "../../../runtime/wasmgc/async/prepared-async-frame-types.js";
import { NativeFrameBindings } from "./native-frame-bindings.js";
import { frameValType, type PreparedFrameReservations } from "./prepared-frame-layout.js";

/** The externref type every native frame signature uses. */
export const ext = { kind: "externref" } as const;
const f64 = { kind: "f64" } as const;

export function fail(detail: string): never {
  throw new Error(`native frame: ${detail}`);
}

/** What every native frame kind binds: its exception tag, the planned bridges and the planned calls. */
export interface NativeFrameCommonDependencies {
  readonly tag: TagReservation;
  readonly bridges: ReadonlyMap<NativeFrameBridge["role"], FunctionReservation>;
  readonly calls: ReadonlyMap<string, FunctionReservation>;
  /** Parent checks complete program/provider/inventory acceptance, not merely layout. */
  assertAccepted(): void;
}

/** The plan rows the shared binding reads; both native frame plans have them. */
type NativeFramePlan<K extends IrAsyncPlan["kind"]> = Pick<
  PreparedNativeAsyncFramePlan,
  "owner" | "frame" | "primary" | "values" | "calls" | "conversions" | "undefinedSource" | "bridges"
> & { readonly auxiliaries: FrameAuxiliaries<K> };

/** What a resource module recorded when it reserved the frame. */
export interface NativeFrameOwner<P> {
  readonly tx: PhysicalModuleReservations;
  readonly input: PreparedNativeFrameInput;
  readonly plan: P;
}

/** The kind-specific inputs of the binding: the plan kind, its planner and the frame fields its plan reserved. */
export interface NativeFrameKind<K extends IrAsyncPlan["kind"], P> {
  readonly kind: K;
  readonly replan: (input: PreparedNativeFrameInput) => PreparedFrameOutcome<P, string>;
  readonly fields: (plan: P) => readonly { readonly name: string; readonly type: ValType; readonly mutable: boolean }[];
}

type FrameRole<K extends IrAsyncPlan["kind"]> = "entry" | FrameAuxiliaryKey<K>;

/** A bound native frame; `resources` lacks only the frame's functions and the kind's own runtime. */
export interface BoundNativeFrame<K extends IrAsyncPlan["kind"]> {
  readonly fn: PreparedIrFunction;
  readonly runtime: CurrentPreparedIrAsyncRuntime;
  readonly bindings: NativeFrameBindings;
  readonly functions: Record<FrameRole<K>, PreparedFrameHandle<WasmFunction>>;
  readonly resources: Omit<PreparedFrameCommonResources, "entry" | "resume"> & PreparedIrFrameMapping;
  /** Re-checks the binding, then fills every frame function with its emitted body. */
  publish(output: Record<FrameRole<K>, Pick<WasmFunction, "body" | "locals">>): void;
}

/** Captures the tag, bridge and call tokens; the returned check fails once any of them changes. */
function retainAssociations(d: NativeFrameCommonDependencies): () => void {
  const tag = d.tag,
    bridges = [...d.bridges],
    calls = [...d.calls];
  return () => {
    if (
      tag !== d.tag ||
      bridges.length !== d.bridges.size ||
      bridges.some(([key, token]) => d.bridges.get(key) !== token) ||
      calls.length !== d.calls.size ||
      calls.some(([key, token]) => d.calls.get(key) !== token)
    )
      fail("changed dependency association");
  };
}

/**
 * Binds each planned bridge and call to its reserved function and maps the plan's operation rows onto them: the
 * calls, the conversions and the undefined source.
 */
function bindOperations(
  bindings: NativeFrameBindings,
  plan: Pick<PreparedNativeAsyncFramePlan, "bridges" | "calls" | "conversions" | "undefinedSource">,
  d: NativeFrameCommonDependencies,
) {
  const bridges = new Map<NativeFrameBridge["role"], PreparedFrameFunction>();
  for (const { role } of plan.bridges) {
    const token = d.bridges.get(role) ?? fail(`missing bridge ${role}`);
    const params = role === "number.box" ? [f64] : role === "number.unbox" ? [ext] : [];
    bridges.set(role, bindings.function(token, params, role === "number.unbox" ? [f64] : [ext]));
  }
  const calls = new Map(
    plan.calls.map((row) => [
      row.referenceKey,
      bindings.function(
        d.calls.get(row.referenceKey) ?? fail(`missing call ${row.referenceKey}`),
        row.params,
        row.results,
      ),
    ]),
  );
  /** A planned native bridge becomes a call of its bound helper; any other operation is kept. */
  const helper = <O extends { readonly kind: "numeric" | "not-required" }>(operation: O | NativeFrameBridge) =>
    operation.kind === "native-helper"
      ? { kind: "helper" as const, target: bridges.get(operation.role) ?? fail(`unplanned bridge ${operation.role}`) }
      : operation;
  return {
    operations: [...bridges.values(), ...calls.values()],
    callTargets: calls,
    callSignatures: new Map(plan.calls.map((row) => [row.referenceKey, { params: row.params, results: row.results }])),
    conversions: plan.conversions.map((row) => ({ ...row, operation: helper(row.operation) })),
    undefinedSource: helper(plan.undefinedSource),
  };
}

/**
 * The kind-neutral half of filling a native frame. It authenticates the owner and the runtime, binds the frame, the
 * tag, the bridges, the calls and the frame's functions, and maps the plan onto them. The caller completes
 * `resources` with `functions` and its kind's runtime, emits, then `publish` re-checks and fills the functions.
 */
export function bindNativeFrame<K extends IrAsyncPlan["kind"], P extends NativeFramePlan<K>>(
  tx: PhysicalModuleReservations,
  reserved: PreparedFrameReservations<K>,
  owner: NativeFrameOwner<P> | undefined,
  d: NativeFrameCommonDependencies,
  frameKind: NativeFrameKind<K, P>,
): BoundNativeFrame<K> {
  if (!owner || owner.tx !== tx) fail("foreign frame reservations");
  const { input, plan } = owner;
  const fn = input.fn;
  const runtime = assertPreparedIrAsyncRuntimeCurrent(fn.unitId, fn.name, fn.asyncPlan, fn.asyncRuntime);
  if (runtime.kind !== "standalone-native-wasmgc") fail("missing native runtime attachment");
  d.assertAccepted();
  const assertAssociations = retainAssociations(d);
  const bindings = new NativeFrameBindings(tx);
  const frame = bindings.struct(reserved.frame);
  const expectedFields = frameKind.fields(plan);
  const assertCurrent = () => {
    d.assertAccepted();
    assertAssociations();
    if (tx.state !== "filling" || fn.asyncRuntime !== runtime) fail("stale frame transaction");
    const current = frameKind.replan(input);
    if (current.kind !== "planned" || preparedIrDataMismatch(current.plan, plan) !== undefined)
      fail("changed source frame plan");
    if (preparedIrDataMismatch(frame.target.fields, expectedFields) !== undefined) fail("changed frame layout");
    bindings.assertCurrent();
  };
  const value = (type: P["primary"]["params"][number]) => frameValType(type, reserved.frame, plan.frame.entry.id);
  const roles: readonly FrameRole<K>[] = ["entry", ...FRAME_AUXILIARIES[frameKind.kind].map((row) => row.key)];
  const functions = Object.fromEntries(
    roles.map((role) => {
      const row = role === "entry" ? plan.primary : plan.auxiliaries[role];
      return [role, bindings.function(reserved[role], row.params.map(value), row.results.map(value))];
    }),
  ) as Record<FrameRole<K>, PreparedFrameHandle<WasmFunction>>;
  const resources: BoundNativeFrame<K>["resources"] = {
    owner: plan.owner,
    frame,
    exceptionTag: bindings.tag(d.tag),
    values: plan.values,
    ...bindOperations(bindings, plan, d),
    allocator: bindings.allocator,
    assertCurrent,
  };
  return {
    fn,
    runtime,
    bindings,
    functions,
    resources,
    publish(output) {
      assertCurrent();
      for (const role of roles) tx.fillFunction(reserved[role], output[role]);
    },
  };
}
