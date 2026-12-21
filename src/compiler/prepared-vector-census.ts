// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) The native vectors' part of the Prepared provider census: each selected grow/store provider joins the one
 * helper the setup plan reserved for its element carrier, on the helper's completed support slot, and the vector
 * layouts are the lane's own type slots.
 */

import type { EmittedPreparedIrProgram } from "../ir/prepared-program/program.js";
import { emittedPhysicalSetupPlan, emittedVectorTypeIndices } from "../ir/prepared-program/program-consumer.js";
import { canonicalProvider } from "../ir/program/data.js";
import type { RuntimeProviderDefinition } from "../ir/runtime/contracts/manifest.js";
import { VECTOR_CALLABLE_DECLARATIONS, VECTOR_CALLABLE_RUNTIME_PROVIDERS } from "../ir/runtime/vector-callables.js";
import type { GeneratorFrameCensus } from "./prepared-generator-frame-census.js";
import { completedFunctionSlot } from "./prepared-physical-signature.js";

/** The vectors' census, or undefined when a vector provider has no completed helper or a helper no provider. */
export function vectorCensus(
  emission: EmittedPreparedIrProgram,
  providers: readonly RuntimeProviderDefinition[],
): GeneratorFrameCensus | undefined {
  const { helpers } = emittedPhysicalSetupPlan(emission).vectors;
  const selected = providers.filter((row) => canonicalProvider(VECTOR_CALLABLE_RUNTIME_PROVIDERS, row));
  const served = new Set<string>(helpers.map(({ element }) => VECTOR_CALLABLE_DECLARATIONS[element].feature));
  if (selected.length !== served.size || !selected.every((row) => served.has(row.feature))) return undefined;
  const rows: GeneratorFrameCensus["rows"][number][] = [];
  for (const { bindingId } of helpers) {
    const slot = completedFunctionSlot(emission, bindingId);
    if (!slot) return undefined;
    rows.push({ bindingId, key: bindingId, params: slot.params, results: slot.results });
  }
  return { providers: selected, rows, types: new Set(emittedVectorTypeIndices(emission)) };
}
