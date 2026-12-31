// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrUnitInventory } from "../identity.js";
import { ProgramAbiMap as CanonicalProgramAbiMap } from "../program/abi.js";

export { ProgramAbiInvariantError } from "../program/abi.js";
export type {
  ProgramAbiSlotSpace,
  ProgramAbiCallableSignature,
  ProgramAbiDerivedUnitRecord,
  ProgramAbiIntent,
  ProgramAbiOrderKey,
  ProgramAbiPlanEntry,
  ProgramAbiFinalIndex,
  ProgramAbiInvariantCode,
} from "../program/abi.js";

// Preserve the original rich inventory type and the exact runtime constructor.
export type ProgramAbiMap = CanonicalProgramAbiMap<IrUnitInventory>;
export const ProgramAbiMap = CanonicalProgramAbiMap<IrUnitInventory>;
