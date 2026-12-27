// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** An evaluated Python program with the kernels it calls, as one typed IR program. */
import { HOST_KERNELS, PYTORCH } from "../../../shared/contracts/compiled-functions.js";
import type { HostStub } from "../../../shared/contracts/host-stub.js";
import { type PlacedFunctions, placeFunctions, segmentsOf } from "../../../link/compiled-functions.js";
import { AllocSiteRegistry } from "../../../ir/analysis/alloc-registry.js";
import { createIrSourceId } from "../../../shared/contracts/identity-values.js";
import type { DataSegment } from "../../addressed-module.js";
import { type ProgramFunction, type ProgramInput, programInput, sourceUnitId } from "../../program-input.js";
import { PythonCode } from "../code.js";
import { functionOf, MODULE_INIT, startOf } from "../program.js";
import { KernelCode } from "./kernels.js";
import { PYTORCH_KERNELS } from "./torch/generated/pytorch-kernels.js";
import type { ResidualProgram } from "./program.js";

export interface KernelOptions {
  /** The host calculates `HOST_KERNELS`, with the program's memory in place. */
  readonly hostKernels?: boolean;
}

export interface EvaluatedProgram {
  readonly input: ProgramInput;
  /** The functions of the host that kernels call. */
  readonly hosts: readonly HostStub[];
  /** The functions that are compiled already, and what stands for them. */
  readonly compiled: PlacedFunctions;
  readonly compiledStubs: readonly HostStub[];
  /** What the memory holds at the start, and how many bytes the kernels take of it before they ask for more. */
  readonly segments: readonly DataSegment[];
  readonly memorySize: number;
}

export function evaluatedProgram(
  fileName: string,
  residual: ResidualProgram,
  { hostKernels = false }: KernelOptions,
): EvaluatedProgram {
  const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: fileName });
  const allocations = new AllocSiteRegistry();
  const start = { unitId: sourceUnitId(sourceId, "module-init", 0), name: MODULE_INIT };
  /** Both languages place their functions as they are asked for, and number them together. */
  const placed: (() => ProgramFunction)[] = [];
  const unitId = (functionAt: () => ProgramFunction) =>
    sourceUnitId(sourceId, "top-level-function", placed.push(functionAt) - 1);
  const home = { sourceId, start, allocations };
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
  const isInside = ({ from, host }: HostStub) => from === PYTORCH && !(hostKernels && HOST_KERNELS.has(host));
  // `snprintf` shares its code with the functions for files, which a kernel never calls: the host needs none of them.
  const isForFiles = ({ from }: HostStub) => from === "wasi_snapshot_preview1";
  const compiledStubs = hosts.filter(isInside);
  const compiled = placeFunctions(
    PYTORCH_KERNELS,
    compiledStubs.map(({ host }) => host),
    (size, alignment) => data.reserve(size, alignment),
  );
  const input = programInput({
    sourceId,
    fileName,
    start: code,
    functions: placed.map((functionAt) => functionAt()),
    globals: [...globals, ...python.globals],
    allocations,
  });
  return {
    input,
    hosts: hosts.filter((stub) => !isInside(stub) && !isForFiles(stub)),
    compiled,
    compiledStubs,
    segments: [...segments, ...segmentsOf(compiled)],
    memorySize: data.size,
  };
}
