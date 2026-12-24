// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8369, #8537) Runs a program on the Prepared path next to the JS engine and tells whether its arrays are vectors.
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../../src/benchmarks/prepared-compile.js";
import { yieldToRpc } from "./prepared-compile-after-rpc.js";

export type VectorProgramTarget = "standalone" | "linear";

export const program = (body: string): string => `export function run() { ${body} }\n`;

/** What each of the functions `names` of `source` answers, and the bytes of the module. */
export async function runAll(source: string, names: readonly string[], target: VectorProgramTarget) {
  await yieldToRpc();
  const entries = names.map((name) => ({ name, arity: 0 }));
  const result = await compilePreparedBenchmark(typedEntryProgram(source, entries), { target });
  if (!result.ok) throw new Error(result.error);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  const exports = new WebAssembly.Instance(module, {}).exports as Record<string, () => number>;
  exports.__module_init?.();
  return { values: names.map((name) => exports[name]!()), binary: Buffer.from(result.binary) };
}

/** The answers, and whether no array of the program is the realm's. */
export async function buildAll(source: string, names: readonly string[], target: VectorProgramTarget) {
  const { values, binary } = await runAll(source, names, target);
  // The name of the function that allocates an array of the realm.
  return { values, vector: !binary.includes(":array-create") };
}

export async function build(source: string, target: VectorProgramTarget = "standalone") {
  const { values, vector } = await buildAll(source, ["run"], target);
  return { value: values[0], vector };
}

/** The JS engine's answer, in a fresh realm: some programs change a prototype. */
export function expected(source: string, name = "run"): number {
  return Number(runInContext(`${source.replaceAll("export function", "function")}\n${name}()`, createContext({})));
}

/** `const a`, of the values of `element` for each `i` below `length`. */
export const filled = (length: number, element = "i"): string =>
  `const a = []; for (let i = 0; i < ${length}; i++) a.push(${element});`;

/** The body of `run` by what the program shows. */
type Programs = Readonly<Record<string, string>>;

/**
 * On both backends, programs whose arrays are vectors, and programs that keep the realm array since a vector could not
 * reproduce what they do. Each has to answer what the JS engine does.
 */
export function describeVectorPrograms(title: string, vectors: Programs, realmArrays: Programs): void {
  describe.each<VectorProgramTarget>(["standalone", "linear"])(`${title} on %s`, (target) => {
    it.each(Object.entries(vectors))("lowers %s on a vector", async (_, body) => {
      expect(await build(program(body), target)).toEqual({ value: expected(program(body)), vector: true });
    });

    it.each(Object.entries(realmArrays))("keeps the realm array for %s", async (_, body) => {
      expect(await build(program(body), target)).toEqual({ value: expected(program(body)), vector: false });
    });
  });
}
