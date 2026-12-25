// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Programs whose linear memory a test looks at.
import binaryen from "binaryen";
import { compilePreparedBenchmark, typedEntryProgram } from "../../src/benchmarks/prepared-compile.js";
import { type Exports, instantiate } from "./neutral-programs.js";

export type WithMemory = Exports & { memory: WebAssembly.Memory };

export async function compiledForLinearMemory(source: string, names: readonly string[]): Promise<WithMemory> {
  const program = typedEntryProgram(
    source,
    names.map((name) => ({ name, arity: 1 })),
  );
  const built = await compilePreparedBenchmark(program, { target: "linear" });
  if (!built.ok) throw new Error(built.error);
  const module = binaryen.readBinary(built.binary);
  module.addMemoryExport("0", "memory");
  const binary = module.emitBinary();
  module.dispose();
  return instantiate(binary) as WithMemory;
}
