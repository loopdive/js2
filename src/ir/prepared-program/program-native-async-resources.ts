// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { assertPreparedIrProgram } from "../program-validation.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import {
  PreparedIrProgramInvariantError,
  type PreparedIrProgram,
  type PreparedIrBackendOptions,
  type PreparedIrProgramRuntimeProjection,
} from "./program.js";
import {
  deriveNativePromiseResourcePlan,
  type NativePromiseConfiguration,
  type NativePromiseResourcePlan,
} from "../program/native-promise-resources.js";
import {
  collectNativePromiseSourceCensus,
  type NativePromiseSourceCensus,
  type NativePromiseInventoryObligation,
} from "../program/native-promise-inventory.js";
import {
  observeNativeStringValueProducer,
  type NativeCarrierProducerObservation,
} from "../../backend/wasmgc/resources/native-promise-inventory.js";
import type { NativeStringValueReservationInput } from "../../backend/wasmgc/program/native-string-values.js";

/** Authenticate the program and projection; runtime configuration remains an explicit caller choice. */
export function planNativePromiseResources(
  program: PreparedIrProgram,
  options: PreparedIrBackendOptions,
  projection: PreparedIrProgramRuntimeProjection,
  configuration: NativePromiseConfiguration,
): NativePromiseResourcePlan {
  assertPreparedIrProgram(program);
  if (
    !program.runtime.includes(projection) ||
    projection.backend !== options.backend ||
    projection.target !== options.target
  ) {
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "native Promise resources: selected projection does not belong to the requested program/backend/target",
    );
  }
  return deriveNativePromiseResourcePlan({
    functions: program.ir.functions,
    selectedFunctions: projection.prepared.functions,
    derivedUnits: program.derivedUnits,
    abiEntries: program.abi.entries,
    policy: projection.prepared.manifest.policy,
    providers: projection.prepared.manifest.providers,
    backend: options.backend,
    target: options.target,
    configuration,
  });
}

export type NativePromiseInventoryPreflight =
  | { readonly kind: "not-required" }
  | {
      readonly kind: "unavailable";
      readonly source: NativePromiseSourceCensus;
      readonly observations: readonly NativeCarrierProducerObservation[];
      readonly obligations: readonly NativePromiseInventoryObligation[];
    };

/** Account for real inputs without certifying the still-incomplete native group. */
export function planNativePromiseInventoryPreflight(
  program: PreparedIrProgram,
  options: PreparedIrBackendOptions,
  projection: PreparedIrProgramRuntimeProjection,
  nativeStrings: NativeStringValueReservationInput | undefined,
  configuration: NativePromiseConfiguration | undefined,
): NativePromiseInventoryPreflight {
  if (
    !program ||
    !Array.isArray(program.runtime) ||
    !program.runtime.includes(projection) ||
    projection.backend !== options.backend ||
    projection.target !== options.target
  ) {
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "native Promise inventory: selected projection does not belong to the requested program/backend/target",
    );
  }
  const source = collectNativePromiseSourceCensus(program, projection, options);
  // Self-check (#7380): the census does not validate the whole program. Before the early return, so both paths run it.
  if (preparedValidationEnabled()) assertPreparedIrProgram(program);
  if (!source.required) return { kind: "not-required" };
  const observations = nativeStrings ? [observeNativeStringValueProducer(source, nativeStrings)] : [];
  const obligations: NativePromiseInventoryObligation[] = [];
  const noteObligation = (code: NativePromiseInventoryObligation["code"], detail: string): void => {
    obligations.push({ code, unitId: source.anchorUnitId, detail });
  };
  if (configuration) planNativePromiseResources(program, options, projection, configuration);
  else noteObligation("missing-runtime-configuration", "selected native Promise runtime configuration is unavailable");
  if (!nativeStrings) noteObligation("producer-declaration", "native string/value producer input is unavailable");
  noteObligation(
    "producer-declaration",
    "complete native Promise, closure, vector, formatter, frame and boundary producer observations are unavailable",
  );
  noteObligation("source-carrier-association", "complete source-to-native-carrier associations are unavailable");
  noteObligation("dispatch-evidence", "native property lookup and callable dispatch owner evidence is unavailable");
  noteObligation("construction-contract", "independent native producer construction contracts are unavailable");
  noteObligation("complete-composition", "complete native Promise inventory composition has not been issued");
  return { kind: "unavailable", source, observations, obligations };
}
