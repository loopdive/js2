// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrAsyncPlan } from "../../../ir/core/async-plan.js";
import type {
  PreparedHostAsyncFramePlan,
  PreparedAsyncFrameSignatureType,
} from "../../../ir/program/prepared-async-frame-plan.js";
import type { FrameAuxiliaries, FrameAuxiliaryKey } from "../../../ir/program/prepared-async-frame-declarations.js";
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

/**
 * A frame signature type as a wasm type: the frame's support ref becomes a ref to its reserved struct. Given the
 * frame's `binding`, a support ref to any other frame fails.
 */
export function frameValType(
  type: PreparedAsyncFrameSignatureType,
  frame: TypeReservation,
  binding?: IrBindingId,
): ValType {
  if (type.kind !== "support-ref") return type;
  if (binding !== undefined && type.ref.binding.bindingId !== binding)
    throw new Error("prepared async resources: foreign frame signature");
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
