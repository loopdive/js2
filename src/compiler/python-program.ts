// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a Python program (`frontend/python/`) with the optimizer, the runtime and the backends of JavaScript
 * programs. The module exports the program's functions of numbers. `src/runtime/python-run.ts` starts one as its host.
 */
import { buildCapabilityRequirements } from "../capability-registry.js";
import { emitBinary } from "../emit/binary.js";
import { emitWat } from "../emit/wat.js";
import { STACK_POINTER, STACK_SIZE } from "../frontend/addressed-module.js";
import type { ObjectLibrary } from "../frontend/python/objects/library.js";
import {
  type FindModule,
  type ResidualProgram,
  residualProgram,
  type SourceFile,
} from "../frontend/python/staged/program.js";
import { evaluatedProgram, type KernelOptions } from "../frontend/python/staged/whole-program.js";
import { pythonProgram } from "../frontend/python/program.js";
import type { Accelerator } from "../frontend/python/staged/support.js";
import { buildHostImportInventory } from "../host-import-policy.js";
import type { CompileOptions, CompileResult } from "../index.js";
import type { WasmModule } from "../ir/types.js";
import { joinFunctions, withCode } from "../link/compiled-functions.js";
import { connectHosts, openModule } from "../runtime/platform/host-functions.js";
import { EMBEDDER_RANDOM } from "../shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../shared/contracts/host-time.js";
import { THROWN_VALUE_EXPORTS } from "../shared/contracts/thrown-value-abi.js";
import { EMBEDDER_WEBGPU_KERNELS, WEBGPU_KERNEL_HOST } from "../shared/contracts/webgpu-kernels-abi.js";
import { requestedCompileTarget, resolveCompileTargetProfile } from "../target-profile.js";
import { buildImportManifest } from "./import-manifest.js";
import { joinLibrary } from "./joined-library.js";
import { failResult } from "./output.js";
export { outcomeOf, type PythonOutcome, type PythonRun, runPython } from "../runtime/python-run.js";
import { compileSourceProgram, type SourceBackend } from "./source-program.js";

export interface PythonCompileOptions {
  readonly backend: SourceBackend;
  readonly fileName?: string;
  /** CPython's objects, for values whose types the program does not say (`third_party/cpython/objects.wasm`). */
  readonly objects?: ObjectLibrary;
}

/** Throws a `PythonCompileError` for a program the frontend refuses; any other error is a fault of the compiler. */
export function compilePython(
  source: string,
  { backend, fileName = "main.py", objects: library }: PythonCompileOptions,
): Uint8Array {
  if (library && backend !== "wasmgc") throw new Error("CPython's objects are only supported with the backend wasmgc");
  const { input, objects } = pythonProgram(source, fileName, library);
  if (!objects) return emitBinary(compileSourceProgram(input, fileName, backend));
  const program = compileSourceProgram(input, fileName, backend, 0);
  return emitBinary(
    joinLibrary(program, objects.library.library, objects.stubs, objects.library.selection(objects.names)),
  );
}

interface ModuleOptions extends KernelOptions {
  /** WasmGC if there is none. */
  readonly backend?: SourceBackend;
}

export interface EvaluationOptions extends ModuleOptions {
  /** The program finds it at `torch.accelerator`, and if it uses that, it runs on a host with one only. */
  readonly accelerator?: Accelerator;
}

/** The program is evaluated: what does not depend on its input runs now, and it can use `torch`. */
export function compileEvaluatedPython(
  main: SourceFile,
  find: FindModule,
  { accelerator, ...options }: EvaluationOptions = {},
): Uint8Array {
  return binaryOf(moduleWithKernels(main.name, residualProgram(main, find, accelerator), options));
}

interface ModuleWithKernels {
  readonly module: WasmModule;
  /** The code of the functions that were compiled beforehand, by their place in the module. */
  readonly codes: ReadonlyMap<number, Uint8Array> | undefined;
}

function moduleWithKernels(
  fileName: string,
  residual: ResidualProgram,
  { backend = "wasmgc", ...options }: ModuleOptions = {},
): ModuleWithKernels {
  const { input, hosts, compiled, compiledStubs, segments, memorySize } = evaluatedProgram(fileName, residual, options);
  const module = openModule(compileSourceProgram(input, fileName, backend, memorySize));
  module.dataSegments = [...module.dataSegments, ...segments];
  if (hosts.length) {
    connectHosts(module, hosts);
    // A program that only asks for the time has none.
    if (module.memories.length) module.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
  }
  const stack = { pointer: STACK_POINTER, size: STACK_SIZE };
  return { module, codes: compiledStubs.length ? joinFunctions(module, compiled, compiledStubs, stack) : undefined };
}

function binaryOf({ module, codes }: ModuleWithKernels): Uint8Array {
  const binary = emitBinary(module);
  return codes ? withCode(binary, codes) : binary;
}

/** What `compile` answers for a program that calls the kernels of a library: these are C and address the memory. */
export function compileWithKernels(
  fileName: string,
  residual: ResidualProgram,
  options: CompileOptions,
): CompileResult {
  const { deferTopLevelInit, emitWat: wantsWat = true } = options;
  const target = requestedCompileTarget(options);
  if (target !== "standalone") {
    const message = `The arrays and clocks of Python's libraries compile for WasmGC only, not for target "${target}"`;
    return failResult([{ message, file: fileName, line: 1, column: 1, severity: "error" }]);
  }
  const program = moduleWithKernels(fileName, residual);
  const { module } = program;
  const requests = hostRequests(module);
  // No engine waits in a start that it calls itself.
  const waits = module.imports.some(({ module: from }) => from === WEBGPU_KERNEL_HOST);
  if (!deferTopLevelInit && !waits) startByItself(module);
  // With it the host knows an exception of the program, whose text is in the output.
  if (module.tags.length > 0) module.exports.push({ name: THROWN_VALUE_EXPORTS.tag, desc: { kind: "tag", index: 0 } });
  return {
    ...failResult([]),
    ...requests,
    targetProfile: resolveCompileTargetProfile(options),
    success: true,
    binary: binaryOf(program),
    wat: wantsWat ? emitWat(module) : "",
    hasTopLevelStatements: true,
  };
}

/** The clocks, random bits and the graphics processor, if the program asks for them. */
function hostRequests(module: WasmModule): Pick<CompileResult, "imports" | "capabilityRequirements"> {
  const services = [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_RANDOM];
  module.platformCapabilityImportProvenance = new Map(
    module.imports.map((entry) => [entry, services.find(({ name }) => name === entry.name) ?? EMBEDDER_WEBGPU_KERNELS]),
  );
  const imports = buildImportManifest(module);
  const inventory = buildHostImportInventory(module, imports, [], "none");
  return { imports, capabilityRequirements: buildCapabilityRequirements(module, inventory, "none") };
}

/** Let the engine call what the host would call first. */
function startByItself(module: WasmModule): void {
  const start = module.exports.find(({ name }) => name === "__module_init")!;
  module.startFuncIdx = start.desc.index;
  module.exports = module.exports.filter((each) => each !== start);
}
