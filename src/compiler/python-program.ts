// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a Python program (`packages/frontend-python/`) with the optimizer, the runtime and the backends of JavaScript
 * programs. The module exports the program's functions of numbers. `src/runtime/python-run.ts` starts one as its host.
 */
import { buildCapabilityRequirements } from "../capability-registry.js";
import { emitBinary } from "../emit/binary.js";
import { emitWat } from "../emit/wat.js";
import type { ObjectLibrary } from "../../packages/frontend-python/src/objects/library.js";
import {
  type FindModule,
  type ResidualProgram,
  residualProgram,
  type SourceFile,
} from "../../packages/frontend-python/src/staged/program.js";
import type { KernelOptions } from "../../packages/frontend-python/src/staged/kernel-code.js";
import { evaluatedProgram } from "../../packages/frontend-python/src/staged/whole-program.js";
import { pythonProgram } from "../../packages/frontend-python/src/program.js";
import type { Accelerator } from "../../packages/frontend-python/src/staged/support.js";
import { buildHostImportInventory } from "../host-import-policy.js";
import type { CompileOptions, CompileResult } from "../index.js";
import type { WasmModule } from "../ir/types.js";
import { THROWN_VALUE_EXPORTS } from "../shared/contracts/thrown-value-abi.js";
import { requestedCompileTarget, resolveCompileTargetProfile } from "../target-profile.js";
import { buildImportManifest } from "./import-manifest.js";
import { joinLibrary } from "./joined-library.js";
import { compileKernels } from "./python-kernels.js";
import { binaryOf, type CompletedModule, startByItself, withKernelImage } from "./kernel-image.js";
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
  const program = compileSourceProgram(input, fileName, backend, { size: 0 });
  return emitBinary(joinLibrary(program, objects.library, objects.stubs, objects.selection));
}

interface ModuleOptions extends KernelOptions {
  /** WasmGC if there is none. */
  readonly backend?: SourceBackend;
}

export interface EvaluationOptions extends ModuleOptions {
  /** Additional read-only UTF-8 files below the program's virtual root. */
  readonly textFiles?: ReadonlyMap<string, string>;
  /** The program finds it at `torch.accelerator`, and if it uses that, it runs on a host with one only. */
  readonly accelerator?: Accelerator;
}

/** The program is evaluated: what does not depend on its input runs now, and it can use `torch`. */
export function compileEvaluatedPython(
  main: SourceFile,
  find: FindModule,
  { accelerator, textFiles, ...options }: EvaluationOptions = {},
): Uint8Array {
  return binaryOf(
    moduleWithKernels(main.name, residualProgram(main, find, accelerator, undefined, textFiles), options),
  );
}

function moduleWithKernels(
  fileName: string,
  residual: ResidualProgram,
  { backend = "wasmgc", ...options }: ModuleOptions = {},
): CompletedModule {
  const { input, ...image } = evaluatedProgram(fileName, residual, compileKernels, options);
  const memory = image.compiled.length ? { size: image.memorySize, forJoinedCode: true } : undefined;
  return withKernelImage(compileSourceProgram(input, fileName, backend, memory), image);
}

/** What `compile` answers for a program that calls the kernels of a library: these are C and address the memory. */
export function compileWithKernels(
  fileName: string,
  residual: ResidualProgram,
  options: CompileOptions,
): CompileResult {
  const { deferTopLevelInit, emitWat: wantsWat = true } = options;
  const target = requestedCompileTarget(options);
  const linear = target === "linear" && residual.scalarKernelsOnly;
  if (target !== "standalone" && !linear) {
    const message = `The arrays and clocks of Python's libraries compile for WasmGC only, not for target "${target}"`;
    return failResult([{ message, file: fileName, line: 1, column: 1, severity: "error" }]);
  }
  const program = moduleWithKernels(fileName, residual, { backend: linear ? "linear" : "wasmgc" });
  const { module } = program;
  const requests = hostRequests(module);
  if (!deferTopLevelInit) startByItself(module);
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
  const imports = buildImportManifest(module);
  const inventory = buildHostImportInventory(module);
  return { imports, capabilityRequirements: buildCapabilityRequirements(module, inventory, "none") };
}
