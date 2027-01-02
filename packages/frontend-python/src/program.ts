// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Python program as the typed IR program that the shared preparation, optimizer and backends take. */
import { AllocSiteRegistry } from "@loopdive/js2-core/ir/analysis/alloc-registry.js";
import type { IrFunction } from "@loopdive/js2-core/ir/core/nodes.js";
import { createIrSourceId } from "@loopdive/js2-core/shared/contracts/identity-values.js";
import {
  type ProgramFunction,
  type ProgramInput,
  programInput,
  sourceUnitId,
} from "@loopdive/js2-core/frontend/program-input.js";
import { type CodeHome, type PlacedFunction, PythonCode } from "./code.js";
import { ObjectKnowledge } from "./objects/knowledge.js";
import type { ObjectLibrary, ObjectUse } from "./objects/library.js";
import { parsePython } from "./parser.js";
import type { Statement } from "./syntax.js";

export const MODULE_INIT = "<module-init>";

export interface PythonProgram {
  readonly input: ProgramInput;
  /** Present if some value of the program has no known type. */
  readonly objects?: ObjectUse;
}

const isPublic = (name: string): boolean => !name.startsWith("_");

/** `library`: for values whose types are not known. Without it such a program is refused. */
export function pythonProgram(source: string, fileName: string, library?: ObjectLibrary): PythonProgram {
  const statements = parsePython(source);
  if (!library) return programOf(statements, fileName, { exports: isPublic });
  const knowledge = new ObjectKnowledge();
  return knowledge.settle(() =>
    programOf(statements, fileName, { exports: isPublic, objects: { library, knowledge } }),
  );
}

/** `border`: what the program shares with its host. */
export function programOf(
  statements: readonly Statement[],
  fileName: string,
  border: Pick<CodeHome, "exports" | "foreign" | "objects">,
): PythonProgram {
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
  const input = programInput({ sourceId, fileName, start, functions: functions.map(functionOf), globals, allocations });
  return border.objects?.knowledge.isUsed ? { input, objects: code.objects!.use } : { input };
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
