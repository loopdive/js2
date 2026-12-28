// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Programs on linear memory whose exports take and answer any value, in a page that can call them. */
import { JSDOM } from "jsdom";
import { expect } from "vitest";
import { compile } from "../../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../../src/runtime.js";
import { TEXT_MEMORY } from "../../src/shared/contracts/text-copy-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../../src/shared/contracts/value-bridge-abi.js";

export interface LoadedProgram {
  readonly api: Record<string, (...args: any[]) => any>;
  /** The button that `source` adds to its page. */
  readonly button: HTMLButtonElement;
  /** The size of the program's memory. */
  bytes(): number;
}

/** Compiles `source`; each call of the result makes a new instance in a page of its own. */
export async function linearProgramOnPage(source: string): Promise<() => LoadedProgram> {
  const options = { fileName: "program.ts", ir: true, target: "linear", skipSemanticDiagnostics: true } as const;
  const result = await compile(source, options);
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  return () => {
    const root = new JSDOM("<main></main>").window.document.querySelector("main")!;
    const imports = buildCompiledImports(result, {}, { pageAccess: "trusted", domRoot: root });
    const instance = new WebAssembly.Instance(module, imports as unknown as WebAssembly.Imports);
    imports.setInstance!(instance);
    const memory = instance.exports[VALUE_BRIDGE_PREFIX + TEXT_MEMORY] as WebAssembly.Memory;
    return {
      api: wrapCompiledExports(result, instance) as LoadedProgram["api"],
      button: root.querySelector("button")!,
      bytes: () => memory.buffer.byteLength,
    };
  };
}
