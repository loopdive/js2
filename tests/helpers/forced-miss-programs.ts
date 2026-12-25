// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9022) Random programs in the forms that make the compiler guess differently: with types and without them, and with
// chosen run-time checks missing. Each form has to answer what the JS engine does.
import { type PreparedBenchmarkProgram, stripTypes, typedEntryProgram } from "../../src/benchmarks/prepared-compile.js";
import type { ForcedMisses } from "../../src/shared/contracts/forced-misses.js";
import { expected, runProgram, type ProgramTarget } from "./prepared-program-answers.js";
import { OBJECT_PROGRAM_HELPERS, randomObjectFunction } from "./random-object-program.js";
import { randomPrototypeProgram } from "./random-prototype-program.js";
import { randomTypedProgram } from "./random-typed-program.js";

export interface GuessingProgram {
  readonly names: readonly string[];
  /** The whole program as one JavaScript text, for the JS engine. */
  readonly source: string;
  readonly forms: Readonly<Record<string, PreparedBenchmarkProgram>>;
}

const entry = (source: string, names: readonly string[]): PreparedBenchmarkProgram =>
  typedEntryProgram(
    source,
    names.map((name) => ({ name, arity: 0 })),
  );

const seedNames = (seed: number, count: number): string[] => Array.from({ length: count }, (_, i) => `seed${seed + i}`);

/** Functions whose property reads and writes meet objects of several forms. */
export function objectProgram(seed: number, count: number): GuessingProgram {
  const names = seedNames(seed, count);
  const source = OBJECT_PROGRAM_HELPERS + names.map((name, i) => randomObjectFunction(name, seed + i)).join("");
  return { names, source, forms: { objects: entry(source, names) } };
}

/** Functions that call the methods of a large prototype on receivers of several forms. */
export function prototypeProgram(seed: number, count: number): GuessingProgram {
  const names = seedNames(seed, count);
  const source = randomPrototypeProgram(seed, names);
  return { names, source, forms: { prototypes: entry(source, names) } };
}

/** The same functions with their types and with the types erased. */
export function typedProgram(seed: number, count: number): GuessingProgram {
  const { typed, driver, functions, entries: names } = randomTypedProgram(seed, count);
  const erased = stripTypes(typed);
  const form = (file: string, text: string): PreparedBenchmarkProgram => {
    const main = entry(`import { ${functions.join(", ")} } from "./${file}";\n${driver}`, names);
    return { ...main, files: { ...main.files, [file]: text } };
  };
  return {
    names,
    source: erased + driver,
    forms: { typed: form("typed.ts", typed), erased: form("typed.mjs", erased) },
  };
}

/** No check misses, all do, or every second one. */
export const MISSES: readonly (ForcedMisses | undefined)[] = [
  undefined,
  { every: 1, first: 0 },
  { every: 2, first: 0 },
  { every: 2, first: 1 },
];

export interface FormAnswers {
  readonly form: string;
  readonly values: readonly number[];
  readonly binary: Buffer;
}

/** What each form of `program` answers with each of `misses`, beside the JS engine's answers. */
export async function answers(
  program: GuessingProgram,
  target: ProgramTarget,
  misses: readonly (ForcedMisses | undefined)[],
): Promise<{ readonly engine: readonly number[]; readonly forms: readonly FormAnswers[] }> {
  const forms: FormAnswers[] = [];
  for (const [name, files] of Object.entries(program.forms))
    for (const forcedMisses of misses) {
      const form = `${name}, misses ${forcedMisses ? `${forcedMisses.first} + n * ${forcedMisses.every}` : "none"}`;
      const answer = await runProgram(files, program.names, { target, forcedMisses });
      forms.push({ form, ...answer });
    }
  return { engine: program.names.map((name) => expected(program.source, name)), forms };
}
