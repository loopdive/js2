// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** An evaluated Python program with the kernels it calls, as one typed IR program. */
import { AllocSiteRegistry } from "@loopdive/js2-core/ir/analysis/alloc-registry.js";
import { createIrSourceId } from "@loopdive/js2-core/shared/contracts/identity-values.js";
import {
  type ProgramFunction,
  type ProgramInput,
  programInput,
  sourceUnitId,
} from "@loopdive/js2-core/frontend/program-input.js";
import { PythonCode } from "../code.js";
import { functionOf, MODULE_INIT, startOf } from "../program.js";
import type { CompileKernels, KernelImage, KernelOptions, Kernels } from "./kernel-code.js";
import type { ResidualProgram } from "./program.js";

export interface EvaluatedProgram extends KernelImage {
  readonly input: ProgramInput;
}

export function evaluatedProgram(
  fileName: string,
  residual: ResidualProgram,
  compileKernels: CompileKernels,
  options?: KernelOptions,
): EvaluatedProgram {
  const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: fileName });
  const allocations = new AllocSiteRegistry();
  const start = { unitId: sourceUnitId(sourceId, "module-init", 0), name: MODULE_INIT };
  /** Both languages place their functions as they are asked for, and number them together. */
  const placed: (() => ProgramFunction)[] = [];
  const unitId = (functionAt: () => ProgramFunction) =>
    sourceUnitId(sourceId, "top-level-function", placed.push(functionAt) - 1);
  const home = { sourceId, start, storageOwner: start.unitId, firstGlobal: 0, allocations };
  const kernels: Kernels = compileKernels(
    { ...home, unitId: (ordinal) => unitId(() => kernels.module.functions[ordinal]!) },
    residual.kernels,
  );
  const python: PythonCode = new PythonCode(residual.statements, {
    ...home,
    firstGlobal: kernels.module.globals.length,
    foreign: kernels,
    unitId: (ordinal) => unitId(() => functionOf(python.functions[ordinal]!)),
  });
  const code = startOf(python.translate());
  const image = kernels.finish(options);
  const input = programInput({
    sourceId,
    fileName,
    start: code,
    functions: placed.map((functionAt) => functionAt()),
    globals: [...kernels.module.globals, ...python.globals],
    allocations,
  });
  return { input, ...image };
}
