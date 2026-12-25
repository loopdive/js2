// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) Which part of a source file a function of the final IR was written as.

import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import type { PreparedIrProgram } from "../program/prepared-contracts.js";

export type AnnotatedProgram = Pick<PreparedIrProgram, "ir" | "inventory" | "derivedUnits">;

/** The unit in the source text that `unitId` is, or was derived from. */
export function sourceUnit(program: AnnotatedProgram, unitId: IrUnitId): IrUnitRecord | undefined {
  const derived = program.derivedUnits.find((record) => record.id === unitId);
  return derived
    ? sourceUnit(program, derived.parentId)
    : program.inventory.allUnits.find((record) => record.id === unitId);
}

/** Whether `unit` is where the code of a source line is written, by line number. */
export function lineOwnership(
  program: AnnotatedProgram,
  source: string,
): (unit: IrUnitRecord, line: number) => boolean {
  const lastLines = new Map(
    program.inventory.allUnits
      .filter((unit) => unit.kind !== "module-init")
      .map((unit) => [unit, source.slice(0, unit.declarationEnd).split("\n").length]),
  );
  return (unit, line) => {
    const last = lastLines.get(unit);
    if (last !== undefined) return line >= unit.line && line <= last;
    // A module's own code is what no function holds. A function's first line can also hold code of the module.
    return ![...lastLines].some(([fn, end]) => line > fn.line && line <= end);
  };
}
