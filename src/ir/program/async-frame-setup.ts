// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { physicalAbi } from "./physical-abi.js";
import type { ProgramAbiPlanEntry } from "./abi.js";
import { preparedIrDataMismatch } from "./data.js";
import type { IrSourceRecord } from "../../shared/contracts/ir-unit-inventory.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import {
  planPreparedHostAsyncFrame,
  type PreparedHostAsyncFramePlan,
  type PreparedHostAsyncFrameOutcome,
} from "./prepared-async-frame-plan.js";
import type {
  PreparedNativeFrameInput,
  PreparedNativeGeneratorFrameOutcome,
  PreparedNativeGeneratorFramePlan,
} from "./prepared-async-frame-contracts.js";
import type { PreparedIrProgram, PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";
import { planPreparedNativeGeneratorFrame } from "./prepared-native-generator-frame-plan.js";

export interface AsyncFrameSetup {
  readonly frames: readonly PreparedHostAsyncFramePlan[];
  /** (#7874) Generator owners take the native frame, which its backend resource re-plans from `input`. */
  readonly generators: readonly {
    readonly input: PreparedNativeFrameInput;
    readonly plan: PreparedNativeGeneratorFramePlan;
  }[];
  readonly entries: readonly ProgramAbiPlanEntry[];
}

/** Join real async and generator owners into the existing ABI before any physical reservation. */
export function planAsyncFrameSetup(
  program: PreparedIrProgram,
  options: Pick<RuntimeManifestPolicy, "backend" | "target">,
  projection: PreparedIrProgramRuntimeProjection,
  supplemental: readonly ProgramAbiPlanEntry[],
  anchor: IrSourceRecord,
):
  | { readonly kind: "planned"; readonly setup: AsyncFrameSetup }
  | Extract<PreparedHostAsyncFrameOutcome | PreparedNativeGeneratorFrameOutcome, { kind: "unsupported" }> {
  if (!program.inventory.sources.includes(anchor) || anchor.kind !== "entry")
    throw new Error("async frame anchor does not belong to this program");
  const abi = physicalAbi(program);
  const joined: ProgramAbiPlanEntry[] = [];
  let order = 0;
  const join = (row: ProgramAbiPlanEntry): void => {
    const previous = abi.get(row.id);
    if (previous) {
      if (
        preparedIrDataMismatch(previous, { ...row, order: previous.order, displayName: previous.displayName }) !==
        undefined
      )
        throw new Error(`async frame ABI contradicts existing binding ${row.id}`);
    } else {
      abi.plan(row);
      order = Math.max(order, row.order.declarationOrder + 1);
      joined.push(row);
    }
  };
  supplemental.forEach(join);
  const frames: PreparedHostAsyncFramePlan[] = [];
  const generators: AsyncFrameSetup["generators"][number][] = [];
  if (!projection.prepared.functions.some((fn) => fn.asyncPlan || fn.asyncRuntime)) {
    abi.sealPlan();
    return { kind: "planned", setup: { frames, generators, entries: [] } };
  }
  // Start after all source and supplemental declarations. Each accepted frame advances the same bound.
  for (const { plan } of program.abi.entries) order = Math.max(order, plan.order.declarationOrder + 1);
  joined.length = 0;
  const names = new Set(
    program.abi.entries.flatMap((row) => (row.contract.kind === "export" ? [row.contract.externalName] : [])),
  );
  const ids: number[] = [];
  let nextCallback = 0;
  const callback = (): number => {
    while (names.has(`__cb_${nextCallback}`)) nextCallback++;
    return nextCallback++;
  };
  for (const fn of projection.prepared.functions) {
    if (!fn.asyncPlan && !fn.asyncRuntime) continue;
    const input = Object.freeze({
      fn,
      backend: options.backend,
      target: options.target,
      abiEntries: program.abi.entries,
      anchor,
      declarationOrderStart: order,
    });
    if (fn.asyncPlan?.kind === "generator") {
      const outcome = planPreparedNativeGeneratorFrame(input);
      if (outcome.kind !== "planned") return outcome;
      outcome.plan.entries.forEach(join);
      generators.push({ input, plan: outcome.plan });
      continue;
    }
    const outcome = planPreparedHostAsyncFrame({
      ...input,
      callbacks: { fulfill: callback(), reject: callback(), occupiedIds: ids, occupiedNames: [...names] },
    });
    if (outcome.kind !== "planned") return outcome;
    outcome.plan.entries.forEach(join);
    for (const published of outcome.plan.callbacks) {
      if (names.has(published.externalName)) throw new Error("async callback export collides with another owner");
      names.add(published.externalName);
      ids.push(published.id);
    }
    frames.push(outcome.plan);
  }
  abi.sealPlan();
  return { kind: "planned", setup: { frames, generators, entries: joined } };
}

/** Whether `setup` holds a frame of either kind; each throws through the exception tag. */
export function holdsFrames(setup: AsyncFrameSetup | undefined): boolean {
  return Boolean(setup?.frames.length || setup?.generators.length);
}
