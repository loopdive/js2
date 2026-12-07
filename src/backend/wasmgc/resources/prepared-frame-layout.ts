// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrAsyncPlan } from "../../../ir/core/async-plan.js";
import type {
  PreparedHostAsyncFramePlan,
  PreparedAsyncFrameSignatureType,
} from "../../../ir/program/prepared-async-frame-plan.js";
import type { FrameAuxiliaries, FrameAuxiliaryKey } from "../../../ir/program/prepared-async-frame-declarations.js";
import type { FrameBridge, FrameNumericConversion } from "../../../ir/program/prepared-async-frame-contracts.js";
import type {
  PreparedFrameCommonResources,
  PreparedFrameFunction,
  PreparedIrFrameMapping,
} from "../../../runtime/wasmgc/async/prepared-async-frame-types.js";
import { FRAME_AUXILIARIES } from "../../../shared/contracts/frame-auxiliaries.js";
import type { IrBindingId } from "../../../shared/contracts/ir-identity.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type {
  PhysicalModuleReservations,
  FunctionReservation,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";

/** A frame's struct, its entry and one function per `FRAME_AUXILIARIES` row of plan kind `K`. */
export type PreparedFrameReservations<K extends IrAsyncPlan["kind"]> = {
  readonly frame: TypeReservation;
  readonly entry: FunctionReservation;
} & Readonly<Record<FrameAuxiliaryKey<K>, FunctionReservation>>;

/** A frame signature type as a wasm type: the support ref to the frame `binding` becomes a ref to its struct. */
export function frameValType(
  type: PreparedAsyncFrameSignatureType,
  frame: TypeReservation,
  binding: IrBindingId,
): ValType {
  if (type.kind !== "support-ref") return type;
  if (type.ref.binding.bindingId !== binding) throw new Error("prepared async resources: foreign frame signature");
  return { kind: type.nullable ? "ref_null" : "ref", typeIdx: frame.typeIndex };
}

/** One layout/machinery allocation order for host and materialized native frames of every kind. */
export function reservePreparedFrameLayout<K extends IrAsyncPlan["kind"]>(
  transaction: PhysicalModuleReservations,
  plan: Pick<PreparedHostAsyncFramePlan, "frame" | "primary"> & { readonly auxiliaries: FrameAuxiliaries<K> },
  entry: FunctionReservation,
  kind: K,
): PreparedFrameReservations<K> {
  const fail = (detail: string): never => {
    throw new Error(`prepared async resources: ${detail}`);
  };
  if (entry.key !== plan.primary.bindingId) fail("foreign primary slot");
  const frame = transaction.reserveType(plan.frame.entry.id, {
    kind: "struct",
    name: plan.frame.entry.displayName,
    fields: plan.frame.fields.map((field) => ({ ...field })),
  });
  const value = (type: PreparedAsyncFrameSignatureType) => frameValType(type, frame, plan.frame.entry.id);
  const auxiliaries: Record<string, FunctionReservation> = {};
  for (const { key } of FRAME_AUXILIARIES[kind]) {
    const row = plan.auxiliaries[key as FrameAuxiliaryKey<K>];
    auxiliaries[key] = transaction.reserveFunction(row.bindingId, row.entry.displayName, {
      params: row.params.map(value),
      results: row.results.map(value),
    });
  }
  return Object.freeze({ frame, entry, ...auxiliaries }) as PreparedFrameReservations<K>;
}

type FrameKeptOperation = FrameNumericConversion | { readonly kind: "not-required" };
type FrameOperationRows<B extends FrameBridge> = {
  readonly calls: PreparedHostAsyncFramePlan["calls"];
  readonly conversions: readonly {
    readonly from: ValType;
    readonly to: ValType;
    readonly operation: FrameNumericConversion | B;
  }[];
  readonly undefinedSource: { readonly kind: "not-required" } | B;
};

/**
 * Maps a host or native frame plan's operation rows onto bound functions: each call to its target, and each
 * conversion or undefined source that a bridge lowers to a call of the bridge's function.
 */
export function mapFrameOperations<B extends FrameBridge>(
  plan: FrameOperationRows<B>,
  call: (row: PreparedHostAsyncFramePlan["calls"][number]) => PreparedFrameFunction,
  bridge: (operation: B) => PreparedFrameFunction,
): Omit<PreparedIrFrameMapping, "values"> & Pick<PreparedFrameCommonResources, "conversions" | "undefinedSource"> {
  const callTargets = new Map(plan.calls.map((row) => [row.referenceKey, call(row)]));
  const helper = (operation: B) => ({ kind: "helper" as const, target: bridge(operation) });
  return {
    callTargets,
    callSignatures: new Map(plan.calls.map((row) => [row.referenceKey, { params: row.params, results: row.results }])),
    conversions: plan.conversions.map((row) => ({
      ...row,
      operation: isKept(row.operation) ? row.operation : helper(row.operation),
    })),
    undefinedSource: isKept(plan.undefinedSource) ? plan.undefinedSource : helper(plan.undefinedSource),
  };
}

function isKept(operation: FrameKeptOperation | FrameBridge): operation is FrameKeptOperation {
  return operation.kind === "numeric" || operation.kind === "not-required";
}
