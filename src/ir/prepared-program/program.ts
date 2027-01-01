// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrUnitId } from "../identity.js";
export {
  preparedIrReadonlyMap,
  preparedIrDataMismatch,
  freezePreparedIrValue,
  isDeeplyFrozenPreparedIrValue,
  freezePreparedIrRuntimeValue,
} from "../program/data.js";
export { PreparedIrProgramInvariantError } from "../program/errors.js";
export type { PreparedIrProgramInvariantCode } from "../program/errors.js";
import type { RuntimeManifestPolicy } from "../runtime-manifest.js";
import type { WasmModule } from "../types.js";
import type {
  PreparedIrProgramFailure,
  PreparedIrProgramRuntimeProjection,
  PreparedIrProgram,
} from "../program/prepared-contracts.js";
export type {
  PreparedIrAbiContract,
  PreparedIrAbiEntry,
  PreparedIrAbiSnapshot,
  PreparedIrProgramProducerInput,
  PreparedIrProgramFailure,
  PreparedIrProgramRuntimeProjection,
  PreparedIrProgram,
  IrProgramPreparationResult,
  PreparedIrProgramOwner,
  PreparedIrSourceLocation,
} from "../program/prepared-contracts.js";

/** Resolved physical setup only; no source, policy callback or frontend option bag. */
export interface PreparedIrBackendOptions {
  readonly backend: RuntimeManifestPolicy["backend"];
  readonly target: RuntimeManifestPolicy["target"];
  readonly exceptionKindExport?: boolean;
  readonly sharedExceptionTag: boolean;
  readonly utf8Storage: boolean;
  readonly sourceMap: boolean;
  readonly moduleName: string;
  readonly mapTruthinessSites?: true;
  readonly mapCallTargetSites?: true;
  /** Explicitly resolved by the caller; never read from the environment during emission. */
  readonly stringConcatEmptyIdentity?: boolean;
  readonly numberFormat?: Readonly<{ integerBeforeScratch: boolean }>;
}

declare const acceptedPreparedIrProgramBrand: unique symbol;

/** C owns token authentication; emitting a structurally forged acceptance must fail. */
export interface AcceptedPreparedIrProgram {
  readonly kind: "accepted";
  readonly [acceptedPreparedIrProgramBrand]: true;
  readonly program: PreparedIrProgram;
  readonly options: PreparedIrBackendOptions;
  readonly runtime: PreparedIrProgramRuntimeProjection;
}

export type PreparedIrBackendAcceptance = AcceptedPreparedIrProgram | PreparedIrProgramFailure;

/** Exact physical body receipts, returned by C's actual emission loop. */
export interface EmittedPreparedIrProgram {
  /** Its bodies hold neutral operations (`neutralProgram`), so it has no binary until a backend resolved them. */
  readonly module: WasmModule;
  readonly emittedUnitIds: readonly IrUnitId[];
}

export { locatedFailure, preparedIrProgramOwner, preparedIrProgramOwners } from "../program/owner.js";
