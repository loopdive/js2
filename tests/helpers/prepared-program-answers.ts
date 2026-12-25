// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9022) What a program answers on the Prepared path, and what the JS engine answers. Free of vitest, so that a script
// can use it too.
import { createContext, runInContext } from "node:vm";
import {
  compilePreparedBenchmark,
  type PreparedBenchmarkOptions,
  type PreparedBenchmarkProgram,
  type PreparedBenchmarkTarget,
} from "../../src/benchmarks/prepared-compile.js";
import { yieldToRpc } from "./prepared-compile-after-rpc.js";

export type ProgramTarget = Exclude<PreparedBenchmarkTarget, "wasi">;

/** What each of the exports `names` of `program` answers, and the bytes of the module. */
export async function runProgram(
  program: PreparedBenchmarkProgram,
  names: readonly string[],
  options: PreparedBenchmarkOptions,
) {
  await yieldToRpc();
  const result = await compilePreparedBenchmark(program, options);
  if (!result.ok) throw new Error(result.error);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  const exports = new WebAssembly.Instance(module, {}).exports as Record<string, () => number>;
  exports.__module_init?.();
  return { values: names.map((name) => exports[name]!()), binary: Buffer.from(result.binary) };
}

/** The JS engine's answer, in a fresh realm: some programs change a prototype. */
export function expected(source: string, name = "run"): number {
  return Number(runInContext(`${source.replaceAll("export function", "function")}\n${name}()`, createContext({})));
}
