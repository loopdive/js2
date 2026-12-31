// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compiles a program on the IR path and runs it on a jsdom page.
import { JSDOM } from "jsdom";
import { expect } from "vitest";
import { compile, type CompileOptions, type CompileResult } from "../../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../../src/runtime.js";
import type { PageGlobals } from "../../src/runtime/page-host.js";

export type Target = "standalone" | "linear";

export async function build(source: string, target: Target, options: CompileOptions = {}): Promise<CompileResult> {
  const result = await compile(source, { ...options, ir: true, target });
  expect(result.errors).toEqual([]);
  expect(result.capabilityProviderDiagnostics ?? []).toEqual([]);
  return result;
}

/** Runs `source` in the `section` of a page. */
export const load = async (source: string, target: Target) => run(await build(source, target));

/** Runs a program in the `section` of a page, or on all of `page`. */
export function run(result: CompileResult, pageGlobals: PageGlobals = {}, page?: JSDOM) {
  const { window } = page ?? new JSDOM("<main><p id=outside>out</p><section></section></main>");
  const root = window.document.querySelector("section")!;
  const imports = buildCompiledImports(
    result,
    { dateNow: Date.now },
    // These Web API conformance fixtures exercise the complete browser bridge.
    { pageAccess: "trusted", domRoot: page ? window.document : root, pageGlobals },
  );
  const instance = new WebAssembly.Instance(
    new WebAssembly.Module(result.binary as BufferSource),
    imports as unknown as WebAssembly.Imports,
  );
  imports.setInstance!(instance);
  (instance.exports.__module_init as (() => void) | undefined)?.();
  return {
    root,
    window,
    instance,
    api: wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => any>,
  };
}
