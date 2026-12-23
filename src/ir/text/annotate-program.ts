// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) A source file with the IR of its functions behind the lines it comes from.

import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import type { PreparedIrProgram } from "../program/prepared-contracts.js";
import { annotateSource } from "./annotate-source.js";
import { irFunctionLines } from "./function-lines.js";

type AnnotatedProgram = Pick<PreparedIrProgram, "ir" | "inventory" | "derivedUnits">;

/** The unit in the source text that `unitId` is, or was derived from. */
function sourceUnit(program: AnnotatedProgram, unitId: IrUnitId): IrUnitRecord | undefined {
  const derived = program.derivedUnits.find((record) => record.id === unitId);
  return derived
    ? sourceUnit(program, derived.parentId)
    : program.inventory.allUnits.find((record) => record.id === unitId);
}

/** Whether `unit` is where the code of a source line is written, by line number. */
function lineOwnership(program: AnnotatedProgram, source: string): (unit: IrUnitRecord, line: number) => boolean {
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

/**
 * `source` with the final IR of the program's functions, one instruction per comment. A line that belongs to several
 * functions shows them one after the other. The text of one function is never reordered: an instruction without a
 * position follows the one before it, and so does code from an earlier line, such as a loop's update after its body,
 * which names that line. Support functions the compiler adds have no line in the source and are left out.
 */
export function annotateProgramIr(program: AnnotatedProgram, source: string): string {
  const owns = lineOwnership(program, source);
  const notes = new Map<number, string[]>();
  for (const fn of program.ir.functions) {
    const unit = sourceUnit(program, fn.unitId);
    if (!unit) continue;
    // Inlined code keeps the position it was written at, which is outside the function that now holds it.
    const lines = irFunctionLines(fn, ({ line }) => (line !== undefined && owns(unit, line) ? line : undefined));
    const start = lines.find(({ sourceLine }) => sourceLine !== undefined)?.sourceLine;
    if (start === undefined && fn.unitId !== unit.id) continue;
    let current = unit.kind === "module-init" ? (start ?? unit.line) : unit.line;
    let origin = current;
    for (const { depth, text, sourceLine = origin } of lines) {
      const comesFrom = sourceLine < current && sourceLine !== origin ? `  <- line ${sourceLine}` : "";
      origin = sourceLine;
      current = Math.max(current, sourceLine);
      const note = "  ".repeat(depth) + text + comesFrom;
      const onLine = notes.get(current);
      if (onLine) onLine.push(note);
      else notes.set(current, [note]);
    }
  }
  return annotateSource(source, notes);
}
