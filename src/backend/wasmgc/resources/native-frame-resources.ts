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
import { ext, FRAME_AUXILIARIES } from "../../../shared/contracts/frame-auxiliaries.js";
import { assertPreparedIrAsyncRuntimeCurrent } from "../../../ir/runtime/async-attachment.js";
import type { CurrentPreparedIrAsyncRuntime, PreparedIrFunction } from "../../../ir/runtime/contracts/prepared.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type {
  CallableReservation,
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
import { mapFrameOperations } from "./prepared-frame-operations.js";

const f64 = { kind: "f64" } as const;
const BRIDGE_SIGNATURES: Record<
  NativeFrameBridge["role"],
  { params: readonly ValType[]; results: readonly ValType[] }
> = {
  "number.box": { params: [f64], results: [ext] },
  "number.unbox": { params: [ext], results: [f64] },
  "async.value.undefined": { params: [], results: [ext] },
};

export function fail(detail: string): never {
  throw new Error(`native frame: ${detail}`);
}

/** What every native frame kind binds: its exception tag, the planned bridges and the planned calls. */
export interface NativeFrameCommonDependencies {
  readonly tag: TagReservation;
  readonly bridges: ReadonlyMap<NativeFrameBridge["role"], FunctionReservation>;
  /** All functions of the program by their keys; a frame reads only those of its plan. */
  readonly calls: ReadonlyMap<string, CallableReservation>;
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
  publish(output: Record<FrameRole<K>, NeutralFunction>): void;
}

type PlannedOperations = Pick<PreparedNativeAsyncFramePlan, "bridges" | "calls" | "conversions" | "undefinedSource">;

/** Captures the tag and the plan's bridges and calls; the returned check fails once any of them changes. */
function retainAssociations({ bridges, calls }: PlannedOperations, d: NativeFrameCommonDependencies): () => void {
  const associations = () => [
    d.tag,
    ...bridges.map(({ role }) => d.bridges.get(role)),
    ...calls.map(({ referenceKey }) => d.calls.get(referenceKey)),
  ];
  const retained = associations();
  return () => {
    if (associations().some((token, index) => token !== retained[index])) fail("changed dependency association");
  };
}

/** The program's function that the plan calls by this key. */
function plannedCall({ calls }: NativeFrameCommonDependencies, key: string): FunctionReservation {
  const token = calls.get(key);
  return token?.kind === "function" ? token : fail(`missing call ${key}`);
}

/**
 * Binds each planned bridge and call to its reserved function and maps the plan's operation rows onto them: the
 * calls, the conversions and the undefined source.
 */
function bindOperations(bindings: NativeFrameBindings, plan: PlannedOperations, d: NativeFrameCommonDependencies) {
  const bridges = new Map<NativeFrameBridge["role"], PreparedFrameFunction>();
  for (const { role } of plan.bridges) {
    const { params, results } = BRIDGE_SIGNATURES[role];
    bridges.set(role, bindings.function(d.bridges.get(role) ?? fail(`missing bridge ${role}`), params, results));
  }
  const mapping = mapFrameOperations(
    plan,
    (row) => bindings.function(plannedCall(d, row.referenceKey), row.params, row.results),
    ({ role }) => bridges.get(role) ?? fail(`unplanned bridge ${role}`),
  );
  return { operations: [...bridges.values(), ...mapping.callTargets.values()], ...mapping };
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
  const assertAssociations = retainAssociations(plan, d);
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
