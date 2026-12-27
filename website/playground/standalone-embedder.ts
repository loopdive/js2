// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Browser embedder for the playground's programs (#8059, #9261), on WasmGC and on linear memory.
//
// A module names each service it needs from its platform (`result.capabilityRequirements`). This embedder has
// the clocks (clock@1, monotonic-clock@1), random bits (randomness@1), timers (wake@1), a page (page@1), which is one
// element, and with a device the kernels of Python's libraries on the graphics processor (webgpu-kernels@1). A module that needs
// any other import is refused before it is instantiated. console output
// needs no import: `wrapCompiledExports` hands over what the program printed whenever its code has run.

import type { CompileResult } from "../../src/index.js";
import { buildCompiledImports, moduleExceptionToHost, wrapCompiledExports } from "../../src/runtime.js";
import { printConsoleOutput } from "../../src/runtime/console-output.js";
import { kernelImports, waitingCall, webgpuKernelHost } from "../../src/runtime/webgpu-kernels.js";
import type { GPUDevice } from "../../src/runtime/webgpu-types.js";
import { EMBEDDER_WAKE } from "../../src/shared/contracts/host-time.js";
import { EMBEDDER_WEBGPU_KERNELS } from "../../src/shared/contracts/webgpu-kernels-abi.js";

const PROVIDED_CAPABILITIES: ReadonlySet<string> = new Set([
  "clock",
  "monotonic-clock",
  "page",
  "randomness",
  "wake",
  EMBEDDER_WEBGPU_KERNELS.capabilityId,
]);

export interface EmbedderCapabilities {
  /** The element that is the program's `document.body`. Without one the program has no `document`. */
  readonly page?: Element;
  /** clock@1 provider, epoch milliseconds. */
  readonly dateNow?: () => number;
  /** webgpu-kernels@1 provider. */
  readonly device?: GPUDevice;
  /** Ends a program that waits for the graphics processor. */
  readonly signal?: AbortSignal;
  /** Receives each line the module printed through `console.*`. */
  readonly onStdout?: (line: string) => void;
}

export interface StandaloneInstance {
  /** The program's exports, which take and answer JavaScript values and throw JavaScript errors. */
  readonly exports: Record<string, unknown>;
  /** Cancel the program's timers, so that nothing enters it again on its own. */
  stop(): void;
}

/** What the program's `main()` answers, as a line of output. */
export async function mainAnswer({ exports }: StandaloneInstance): Promise<string | undefined> {
  const answer = await (exports.main as () => unknown)();
  if (answer === undefined) return undefined;
  return `→ ${typeof answer === "object" ? JSON.stringify(answer) : String(answer)}`;
}

/** Whether the program was compiled for a graphics processor and uses it. */
export const usesDevice = ({ capabilityRequirements = [] }: CompileResult): boolean =>
  capabilityRequirements.some(({ id }) => id === EMBEDDER_WEBGPU_KERNELS.capabilityId);

/** Imports of `result` that no capability provided by this embedder owns. */
export function unsupportedImports(result: CompileResult): string[] {
  const owned = new Set(
    (result.capabilityRequirements ?? [])
      .filter(({ id, selectedProviders }) => PROVIDED_CAPABILITIES.has(id) && selectedProviders.includes("embedder"))
      .flatMap(({ imports }) => imports.map(({ module, name }) => `${module}::${name}`)),
  );
  return result.imports.map(({ module, name }) => `${module}::${name}`).filter((key) => !owned.has(key));
}

/**
 * Instantiate a standalone module against the explicit browser capabilities, and run its top-level code. That code has
 * an export of its own with the compile option `deferTopLevelInit`; what it prints and throws is only readable then.
 */
export async function instantiateStandalone(
  result: CompileResult,
  { page, dateNow, device, signal, onStdout }: EmbedderCapabilities = {},
  /** The bytes to run, when they differ from `result.binary` (e.g. after wasm-opt). */
  binary: Uint8Array = result.binary,
): Promise<StandaloneInstance> {
  const missing = unsupportedImports(result);
  if (missing.length > 0) {
    throw new Error(`This program needs imports the standalone embedder does not provide: ${missing.join(", ")}`);
  }
  if (usesDevice(result) && !device) throw new Error("This program needs WebGPU, and there is no device for it");
  // The adapter refuses a clock that the module does not ask for.
  const readsClock = (result.capabilityRequirements ?? []).some(({ id }) => id === "clock");
  const imports = buildCompiledImports(result, readsClock ? { dateNow } : undefined, { domRoot: page });
  // The adapter result also carries lifecycle hooks (setInstance); only its namespace objects are Wasm imports.
  const namespaces = Object.fromEntries(
    Object.entries(imports).filter(([, value]) => typeof value === "object" && value !== null),
  ) as WebAssembly.Imports;
  if (usesDevice(result)) {
    const host = webgpuKernelHost(device!, () => instance.exports.memory as WebAssembly.Memory);
    const read: typeof host.read = async (...places) => {
      printConsoleOutput(instance.exports); // What was printed so far, while the program waits.
      const answer = await host.read(...places);
      signal?.throwIfAborted();
      return answer;
    };
    Object.assign(namespaces, kernelImports({ ...host, read }));
  }
  const { instance }: WebAssembly.WebAssemblyInstantiatedSource = await WebAssembly.instantiate(
    binary as BufferSource,
    namespaces,
  );
  imports.setInstance?.(instance);
  const print = (text: string): void => text.split("\n").forEach((line) => onStdout?.(line));
  const exports = wrapCompiledExports(result, instance, { print }) as Record<string, unknown>;
  const wakeAfter = namespaces[EMBEDDER_WAKE.module]?.[EMBEDDER_WAKE.name] as ((ms: number) => void) | undefined;
  const stop = (): void => wakeAfter?.(Infinity);
  try {
    if (usesDevice(result)) await waitingCall(instance.exports.__module_init as () => unknown)();
    else (exports.__module_init as (() => void) | undefined)?.();
  } catch (error) {
    stop(); // The caller gets no program that it could stop.
    throw moduleExceptionToHost(error, instance.exports as Record<string, Function>);
  } finally {
    printConsoleOutput(instance.exports);
  }
  return { exports, stop };
}
