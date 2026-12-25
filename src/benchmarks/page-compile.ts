// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9449) The compile step of a benchmark that works on its page. `document` comes from the package's own `compile`,
 * whose IR path is the Prepared path of the other benchmarks. The module has one import, the exchange with the page.
 */
import { compile, type CompileResult } from "../index.js";
import { buildCompiledImports, wrapCompiledExports } from "../runtime.js";
import type { PageRoot } from "../runtime/page-host.js";
import { EMBEDDER_PAGE } from "../shared/contracts/page-abi.js";
import {
  buildBenchmark,
  type PreparedBenchmarkBinary,
  type PreparedBenchmarkOptions,
  type PreparedBenchmarkRefusal,
  stripTypes,
} from "./prepared-compile.js";

export interface PageBenchmarkBinary extends PreparedBenchmarkBinary {
  /** Runs the program on `page`. */
  start(page: PageRoot): { instance: WebAssembly.Instance; run: () => unknown };
}

/** `source` exports `run`. Its types go before the compile: its own `declare const document` would hide the page's. */
export async function compilePageBenchmark(
  source: string,
  options: PreparedBenchmarkOptions,
): Promise<PageBenchmarkBinary | PreparedBenchmarkRefusal> {
  let result: CompileResult;
  const build = await buildBenchmark(
    options,
    async () => {
      const { target } = options;
      result = await compile(stripTypes(source), { allowJs: true, fileName: "bench.js", ir: true, target });
      return result;
    },
    EMBEDDER_PAGE.name,
  );
  if (!build.ok) return build;
  const start = (page: PageRoot) => {
    const imports = buildCompiledImports(result, {}, { domRoot: page });
    const module = new WebAssembly.Module(build.binary as BufferSource);
    const instance = new WebAssembly.Instance(module, imports as unknown as WebAssembly.Imports);
    imports.setInstance!(instance);
    (instance.exports.__module_init as (() => void) | undefined)?.();
    return { instance, run: wrapCompiledExports(result, instance).run as () => unknown };
  };
  return { ...build, start };
}
