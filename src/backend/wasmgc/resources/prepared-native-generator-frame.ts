// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { planPreparedNativeGeneratorFrame } from "../../../ir/program/prepared-native-generator-frame-plan.js";
import type {
  PreparedNativeFrameInput,
  PreparedNativeGeneratorFramePlan,
} from "../../../ir/program/prepared-async-frame-contracts.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations, FunctionReservation } from "../../../wasm/physical/module-reservations.js";
import { emitPreparedIrGeneratorFrame } from "../async/prepared-async-frame-adapter.js";
import { reservePreparedFrameLayout, type PreparedFrameReservations } from "./prepared-frame-layout.js";
import {
  bindNativeFrame,
  fail,
  type NativeFrameCommonDependencies,
  type NativeFrameOwner,
} from "./native-frame-resources.js";
import { ext } from "../../../shared/contracts/frame-auxiliaries.js";
import type { NativeRealmGenerators } from "./native-realm-generators.js";

const ANY = { kind: "anyref" } as const;

export type PreparedGeneratorFrameReservations = PreparedFrameReservations<"generator">;
export interface NativeGeneratorFrameDependencies extends NativeFrameCommonDependencies {
  /** `construct (externref) → externref` builds the re-entrancy TypeError; `message` pushes its message. */
  readonly typeError: { readonly construct: FunctionReservation; readonly message: readonly NeutralInstr[] };
  /** (#8038) The realm's generator objects: their creation over a frame and the step type it takes. */
  readonly generators: Pick<NativeRealmGenerators, "create" | "stepTypeIdx">;
}
const owners = new WeakMap<PreparedGeneratorFrameReservations, NativeFrameOwner<PreparedNativeGeneratorFramePlan>>();

/** Reserve the source-owned generator frame: its struct, its factory entry, its resume and (#8038) its step. */
export function reservePreparedNativeGeneratorFrame(
  tx: PhysicalModuleReservations,
  input: PreparedNativeFrameInput,
  entry: FunctionReservation,
): PreparedGeneratorFrameReservations {
  const outcome = planPreparedNativeGeneratorFrame(input);
  if (outcome.kind !== "planned") return fail(outcome.detail);
  const plan = outcome.plan;
  const reserved = reservePreparedFrameLayout(tx, plan, entry, "generator");
  owners.set(reserved, { tx, input, plan });
  return reserved;
}

/** Detached emission and complete revalidation precede publication of the entry and the resume. */
export function fillPreparedNativeGeneratorFrame(
  tx: PhysicalModuleReservations,
  reserved: PreparedGeneratorFrameReservations,
  d: NativeGeneratorFrameDependencies,
): void {
  const owner = owners.get(reserved);
  const bound = bindNativeFrame(tx, reserved, owner, d, {
    kind: "generator",
    replan: planPreparedNativeGeneratorFrame,
    fields: (plan) => plan.frame.fields,
  });
  const output = emitPreparedIrGeneratorFrame(bound.fn, bound.runtime, {
    ...bound.resources,
    ...bound.functions,
    typeError: {
      construct: bound.bindings.function(d.typeError.construct, [ext], [ext]),
      message: d.typeError.message,
    },
    createGenerator: bound.bindings.function(
      d.generators.create,
      [ext, ANY, { kind: "ref_null", typeIdx: d.generators.stepTypeIdx }],
      [ext],
    ),
  });
  bound.publish(output);
  tx.declareFunctionReference(reserved.step);
}
