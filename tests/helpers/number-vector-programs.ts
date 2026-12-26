// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8369, #8537) Runs a program on the Prepared path next to the JS engine and tells whether its arrays are vectors.
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.js";
import { expected, type ProgramTarget, runProgram } from "./prepared-program-answers.js";

export { expected, type ProgramTarget as VectorProgramTarget };

export const program = (body: string): string => `export function run() { ${body} }\n`;

/** What each of the functions `names` of `source` answers, and the bytes of the module. */
export async function runAll(source: string, names: readonly string[], target: ProgramTarget) {
  const entries = names.map((name) => ({ name, arity: 0 }));
  return runProgram(typedEntryProgram(source, entries), names, { target });
}

/** Whether an array is no vector: it is the realm's, or (#9115) holds the elements beside such an array. */
export const hasOtherArrays = (binary: Buffer): boolean => binary.includes(":array-create");

/** The answers, and whether no array of the program is the realm's. */
export async function buildAll(source: string, names: readonly string[], target: ProgramTarget) {
  const { values, binary } = await runAll(source, names, target);
  return { values, vector: !hasOtherArrays(binary) };
}

export async function build(source: string, target: ProgramTarget = "standalone") {
  const { values, vector } = await buildAll(source, ["run"], target);
  return { value: values[0], vector };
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
  describe.each<ProgramTarget>(["standalone", "linear"])(`${title} on %s`, (target) => {
    it.each(Object.entries(vectors))("lowers %s on a vector", async (_, body) => {
      expect(await build(program(body), target)).toEqual({ value: expected(program(body)), vector: true });
    });

    it.each(Object.entries(realmArrays))("keeps the realm array for %s", async (_, body) => {
      expect(await build(program(body), target)).toEqual({ value: expected(program(body)), vector: false });
    });
  });
}
