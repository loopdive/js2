// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9362) Which bodies the program's author wrote. The others are a realm library's, shared by several sites
 * (`__construct:1`) or adapters: what they do says how the realm works, not what the program needs.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { PreparedIrProgram } from "../program/prepared-contracts.js";

export function ownFunctions({
  inventory,
  derivedUnits,
  ir,
}: Pick<PreparedIrProgram, "inventory" | "derivedUnits" | "ir">): readonly IrUnitId[] {
  const libraries = new Set(inventory.sources.filter(({ kind }) => kind === "realm-library").map(({ id }) => id));
  const ofLibraries = new Set(
    [...inventory.allUnits, ...derivedUnits].filter(({ sourceId }) => libraries.has(sourceId)).map(({ id }) => id),
  );
  return ir.functions
    .filter(({ unitId, role, sourceUnit }) => (role === undefined || sourceUnit) && !ofLibraries.has(unitId))
    .map(({ unitId }) => unitId);
}
