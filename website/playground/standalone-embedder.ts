// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Browser embedder for the playground's programs (#8059, #9261), on WasmGC and on linear memory.
//
// A module names each service it needs from its platform (`result.capabilityRequirements`). This embedder has
// the clocks (clock@1, monotonic-clock@1), timers (wake@1) and a page (page@1), which is one element. A module that needs
// any other import is refused before it is instantiated. console output needs no import: the module keeps it in a sink that `flushStdout` reads through
// `__stdout_prepare` and `__stdout_char`.

import type { CompileResult } from "../../src/index.js";
import { buildCompiledImports, moduleExceptionToHost, wrapCompiledExports } from "../../src/runtime.js";
import { EMBEDDER_WAKE } from "../../src/shared/contracts/host-time.js";

const PROVIDED_CAPABILITIES: ReadonlySet<string> = new Set(["clock", "monotonic-clock", "page", "wake"]);

export interface EmbedderCapabilities {
  /** The element that is the program's `document.body`. Without one the program has no `document`. */
  readonly page?: Element;
  /** clock@1 provider, epoch milliseconds. */
  readonly dateNow?: () => number;
  /** Receives each line the module printed through `console.*`. */
  readonly onStdout?: (line: string) => void;
}

export interface StandaloneInstance {
  /** The program's exports, which take and answer JavaScript values and throw JavaScript errors. */
  readonly exports: Record<string, unknown>;
  /** Forward the complete lines printed since the last flush to `onStdout`. */
  flushStdout(): void;
  /** Cancel the program's timers, so that nothing enters it again on its own. */
  stop(): void;
}

/** Imports of `result` that no capability provided by this embedder owns. */
export function unsupportedImports(result: CompileResult): string[] {
  const owned = new Set(
    (result.capabilityRequirements ?? [])
      .filter(({ id, selectedProviders }) => PROVIDED_CAPABILITIES.has(id) && selectedProviders.includes("embedder"))
      .flatMap(({ imports }) => imports.map(({ module, name }) => `${module}::${name}`)),
  );
  return result.imports.map(({ module, name }) => `${module}::${name}`).filter((key) => !owned.has(key));
}

/** Answers a function that hands the complete lines printed since its last call to `onLine`. */
function stdoutReader(exports: WebAssembly.Exports, onLine: ((line: string) => void) | undefined): () => void {
  const prepare = exports.__stdout_prepare as (() => number) | undefined;
  const charAt = exports.__stdout_char as ((index: number) => number) | undefined;
  if (!prepare || !charAt || !onLine) return () => {};
  let consumed = 0;
  let pending = "";
  return () => {
    for (const length = prepare(); consumed < length; consumed++) pending += String.fromCharCode(charAt(consumed));
    const lines = pending.split("\n");
    pending = lines.pop()!;
    lines.forEach(onLine);
  };
}

/**
 * Instantiate a standalone module against the explicit browser capabilities, and run its top-level code. That code has
 * an export of its own with the compile option `deferTopLevelInit`; what it prints and throws is only readable then.
 */
export async function instantiateStandalone(
  result: CompileResult,
  { page, dateNow, onStdout }: EmbedderCapabilities = {},
  /** The bytes to run, when they differ from `result.binary` (e.g. after wasm-opt). */
  binary: Uint8Array = result.binary,
): Promise<StandaloneInstance> {
  const missing = unsupportedImports(result);
  if (missing.length > 0) {
    throw new Error(`This program needs imports the standalone embedder does not provide: ${missing.join(", ")}`);
  }
  // The adapter refuses a clock that the module does not ask for.
  const readsClock = (result.capabilityRequirements ?? []).some(({ id }) => id === "clock");
  const imports = buildCompiledImports(result, readsClock ? { dateNow } : undefined, { domRoot: page });
  // The adapter result also carries lifecycle hooks (setInstance); only its namespace objects are Wasm imports.
  const namespaces = Object.fromEntries(
    Object.entries(imports).filter(([, value]) => typeof value === "object" && value !== null),
  ) as WebAssembly.Imports;
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, namespaces);
  imports.setInstance?.(instance);
  const exports = wrapCompiledExports(result, instance) as Record<string, unknown>;
  const flushStdout = stdoutReader(instance.exports, onStdout);
  const wakeAfter = namespaces[EMBEDDER_WAKE.module]?.[EMBEDDER_WAKE.name] as ((ms: number) => void) | undefined;
  const stop = (): void => wakeAfter?.(Infinity);
  try {
    (exports.__module_init as (() => void) | undefined)?.();
  } catch (error) {
    stop(); // The caller gets no program that it could stop.
    throw moduleExceptionToHost(error, instance.exports as Record<string, Function>);
  } finally {
    flushStdout();
  }
  return { exports, flushStdout, stop };
}
