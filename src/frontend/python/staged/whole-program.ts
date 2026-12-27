// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** An evaluated Python program with the kernels it calls, as one typed IR program. */
import type { HostStub } from "../../../shared/contracts/host-stub.js";
import { AllocSiteRegistry } from "../../../ir/analysis/alloc-registry.js";
import { createIrSourceId } from "../../../shared/contracts/identity-values.js";
import type { DataSegment } from "../../addressed-module.js";
import { type ProgramFunction, type ProgramInput, programInput, sourceUnitId } from "../../program-input.js";
import { PythonCode } from "../code.js";
import { functionOf, MODULE_INIT, startOf } from "../program.js";
import { KernelCode } from "./kernels.js";
import type { Accelerator } from "./support.js";
import { type FindModule, residualProgram, type SourceFile } from "./program.js";

export interface EvaluatedProgram {
  readonly input: ProgramInput;
  /** The functions of the host that kernels call. */
  readonly hosts: readonly HostStub[];
  /** What the memory holds at the start, and how many bytes the kernels take of it before they ask for more. */
  readonly segments: readonly DataSegment[];
  readonly memorySize: number;
}

export function evaluatedProgram(main: SourceFile, find: FindModule, accelerator?: Accelerator): EvaluatedProgram {
  const { name: fileName } = main;
  const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: fileName });
  const allocations = new AllocSiteRegistry();
  const start = { unitId: sourceUnitId(sourceId, "module-init", 0), name: MODULE_INIT };
  /** Both languages place their functions as they are asked for, and number them together. */
  const placed: (() => ProgramFunction)[] = [];
  const unitId = (functionAt: () => ProgramFunction) =>
    sourceUnitId(sourceId, "top-level-function", placed.push(functionAt) - 1);
  const home = { sourceId, start, allocations };
  const residual = residualProgram(main, find, accelerator);
  const kernels = new KernelCode(
    { ...home, unitId: (ordinal) => unitId(() => kernels.module.functions[ordinal]!) },
    residual.kernels,
  );
  const python = new PythonCode(residual.statements, {
    ...home,
    storageOwner: start.unitId,
    firstGlobal: kernels.module.globals.length,
    exportsFunctions: false,
    foreign: kernels,
    unitId: (ordinal) => unitId(() => functionOf(python.functions[ordinal]!)),
  });
  const code = startOf(python.translate());
  kernels.module.finish();
  const { globals, hosts, segments, data } = kernels.module;
  const input = programInput({
    sourceId,
    fileName,
    start: code,
    functions: placed.map((functionAt) => functionAt()),
    globals: [...globals, ...python.globals],
    allocations,
  });
  // `snprintf` shares its code with the functions for files, which a kernel never calls: the host needs none of them.
  const called = hosts.filter(({ from }) => from !== "wasi_snapshot_preview1");
  return { input, hosts: called, segments, memorySize: data.size };
}
