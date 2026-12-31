// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a program's source map takes from the functions that were lifted out of others, and how it refuses a capture. */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrSourceMapDerivedSource, IrUnitInventory } from "../../shared/contracts/ir-unit-inventory.js";
import type { LoweredFunctionResult } from "../from-ast.js";
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import type { SourceUnitLowering } from "./program-source-units.js";

export function sourceMapCaptureInvalid(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", `source map capture: ${detail}`);
}

export function appendSourceMapDerivedRows(
  rows: Map<IrUnitId, IrSourceMapDerivedSource>,
  lowered: LoweredFunctionResult,
  identity: SourceUnitLowering["identity"],
  unit: IrUnitInventory["terminalUnits"][number],
): void {
  for (const row of lowered.sourceMapDerivedSources ?? []) {
    const provenance = lowered.liftedUnitProvenance.find(
      (record) => record.id === row.unitId && !("sourceUnit" in record),
    );
    const donor = identity.unitByUnitId.get(row.donorUnitId);
    if (
      rows.has(row.unitId) ||
      !provenance ||
      !lowered.lifted.some((fn) => fn.unitId === row.unitId) ||
      !donor ||
      donor.sourceId !== unit.sourceId
    )
      sourceMapCaptureInvalid("derived source row differs from actual lifted original-declaration join");
    rows.set(row.unitId, row);
  }
}
