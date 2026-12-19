// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7874) The native generator frames' part of the Prepared provider census. A generator owner selects native-managed
 * providers (its canonical `undefined`, its number bridge), which no support function answers: its frame binds the
 * lane's own functions for them. So the census joins those providers to the frames' runtime attachments, each
 * frame's auxiliaries (its resume, (#8038) its step) to their completed support slots, and each frame's struct to its
 * completed type slot.
 */

import type { EmittedPreparedIrProgram } from "../ir/prepared-program/program.js";
import { emittedPhysicalSetupPlan, emittedProgramBindingIndex } from "../ir/prepared-program/program-consumer.js";
import { canonicalProvider } from "../ir/program/data.js";
import { ASYNC_RUNTIME_PROVIDERS } from "../ir/runtime/async-providers.js";
import type { RuntimeProviderDefinition } from "../ir/runtime/contracts/manifest.js";
import type { ValType } from "../ir/types.js";
import type { IrBindingId } from "../shared/contracts/ir-identity.js";
import { completedFunctionSlot, physicalCallableMatches } from "./prepared-physical-signature.js";

export interface GeneratorFrameCensus {
  /** The selected providers the frames answer. */
  readonly providers: readonly RuntimeProviderDefinition[];
  /** Each frame's auxiliaries, support functions of the emission. */
  readonly rows: readonly {
    readonly bindingId: IrBindingId;
    readonly key: string;
    readonly params: readonly ValType[];
    readonly results: readonly ValType[];
  }[];
  /** The completed type slots of the frame structs. */
  readonly types: ReadonlySet<number>;
}

/**
 * The census of the emission's generator frames against the selected native-managed `providers`, or undefined when a
 * provider is not canonical or no frame selects it, or a frame's auxiliary or struct has no completed slot of its plan.
 */
export function generatorFrameCensus(
  emission: EmittedPreparedIrProgram,
  providers: readonly RuntimeProviderDefinition[],
): GeneratorFrameCensus | undefined {
  const frames = emittedPhysicalSetupPlan(emission).asyncFrames?.generators ?? [];
  const selected = new Set(frames.flatMap(({ input }) => input.fn.asyncRuntime?.providers ?? []));
  const managed = providers.filter((row) => row.implementation.kind === "native-managed");
  if (!managed.every((row) => selected.has(row) && canonicalProvider(ASYNC_RUNTIME_PROVIDERS, row))) return undefined;
  const rows: GeneratorFrameCensus["rows"][number][] = [];
  const types = new Set<number>();
  for (const { plan } of frames) {
    const type = emittedProgramBindingIndex(emission, plan.frame.entry.id);
    if (type?.space !== "type") return undefined;
    for (const auxiliary of Object.values(plan.auxiliaries)) {
      const slot = completedFunctionSlot(emission, auxiliary.bindingId);
      if (!slot || !physicalCallableMatches(emission, auxiliary.bindingId, auxiliary)) return undefined;
      rows.push({
        bindingId: auxiliary.bindingId,
        key: auxiliary.bindingId,
        params: slot.params,
        results: slot.results,
      });
    }
    types.add(type.index);
  }
  return { providers: managed, rows, types };
}
