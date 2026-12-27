// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Python program as the typed IR program that the shared preparation, optimizer and backends take. */
import { AllocSiteRegistry } from "../../ir/analysis/alloc-registry.js";
import type { IrFunction } from "../../ir/core/nodes.js";
import { createIrSourceId } from "../../shared/contracts/identity-values.js";
import { type ProgramFunction, type ProgramInput, programInput, sourceUnitId } from "../program-input.js";
import { type CodeHome, type PlacedFunction, PythonCode } from "./code.js";
import { parsePython } from "./parser.js";
import type { Statement } from "./syntax.js";

export const MODULE_INIT = "<module-init>";

export const pythonProgram = (source: string, fileName: string): ProgramInput =>
  programOf(parsePython(source), fileName, { exports: (name) => !name.startsWith("_") });

export function programOf(
  statements: readonly Statement[],
  fileName: string,
  border: Pick<CodeHome, "exports" | "foreign">,
): ProgramInput {
  const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: fileName });
  const allocations = new AllocSiteRegistry();
  const storageOwner = sourceUnitId(sourceId, "module-init", 0);
  const code = new PythonCode(statements, {
    ...border,
    sourceId,
    start: { unitId: storageOwner, name: MODULE_INIT },
    storageOwner,
    allocations,
    firstGlobal: 0,
    unitId: (ordinal) => sourceUnitId(sourceId, "top-level-function", ordinal),
  });
  const start = startOf(code.translate());
  const { functions, globals } = code;
  return programInput({ sourceId, fileName, start, functions: functions.map(functionOf), globals, allocations });
}

export const startOf = (code: IrFunction): ProgramFunction => ({
  id: code,
  position: { line: 1, column: 1 },
  exported: false,
  code,
});

export const functionOf = ({ unitId, name, position, exported, code }: PlacedFunction): ProgramFunction => ({
  id: { unitId, name },
  position,
  exported,
  code: code!,
});
