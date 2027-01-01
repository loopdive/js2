// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the tests of the census of values share: a compile as the harness of the benchmarks makes it, and what
// the census has of it.
import { expect } from "vitest";
import { type Answers, answersOf } from "../../scripts/lib/value-census/answers.mts";
import { type CensusRow, censusOf } from "../../scripts/lib/value-census/census.mts";
import { type ObservedCompile, observeCompiles } from "../../scripts/lib/value-census/observe.mts";
import { checkAnswers, type RunOptions } from "../../scripts/lib/value-census/run-check.mts";
import { todaysFacts } from "../../scripts/lib/value-census/todays-facts.mts";
import { todaysStruct } from "../../scripts/lib/value-census/todays-structs.mts";
import type { SealedFacts } from "../../src/ir/classes/sealed-facts.js";
import { compile, requiredPreparedPerformanceReport } from "../../src/test262/test262-prepared-entry.js";
import { ts } from "../../src/ts-api.js";

/** `performanceReport` keeps the places of the operations in the code. */
export const OPTIONS = {
  fileName: "program.ts",
  allowJs: true,
  skipSemanticDiagnostics: true,
  validate: false,
  inferModuleStrictArguments: false,
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
  performanceReport: true,
} as const;

export const SLOW = 120_000;

type Compiled = ObservedCompile & { readonly result: Awaited<ReturnType<typeof compile>> };

/** The compiles of `sources`, in their order, as one observer sees them. */
export async function observed(sources: readonly string[]): Promise<Compiled[]> {
  const watch = observeCompiles();
  const results: Compiled["result"][] = [];
  for (const source of sources) results.push(await compile(source, OPTIONS));
  const compiles = watch.stop();
  expect(results.map(({ success, errors }) => success || errors)).toEqual(sources.map(() => true));
  expect(compiles).toHaveLength(sources.length);
  return compiles.map((compiled, at) => ({ ...compiled, result: results[at]! }));
}

/**
 * The facts with the parts that a test changes by hand. As `sealedFacts` makes them, a body without a context has the
 * parts of the whole program: without that, the comparison would report any change as a body that differs from it.
 */
export function restated(facts: SealedFacts, stated: Partial<SealedFacts>): SealedFacts {
  const bodies = new Map(
    [...(stated.bodies ?? facts.bodies)].map(([callable, view]) => {
      const changed = Object.entries(stated).filter(([part]) => part in view);
      return [callable, callable.context ? view : { ...view, ...Object.fromEntries(changed) }] as const;
    }),
  );
  return { ...facts, ...stated, bodies };
}

/** `run` and `compare` take the answers, and the facts, that a test changes by hand. A program is driven by `run(2)`. */
export function analysisOf({ analysis, program, result }: Compiled) {
  const { known, isVector, facts } = analysis!;
  const answers = answersOf(known, isVector);
  /** As the census asks them for the comparison with today's facts (`hook.mts`). */
  const underToday = answersOf(known, isVector, todaysStruct(known, facts));
  return {
    known,
    isVector,
    facts,
    answers,
    underToday,
    rows: censusOf(analysis!, program, answers),
    reported: requiredPreparedPerformanceReport(result)!.types,
    run: (changed: Partial<Answers> = {}, options: Partial<RunOptions> = {}) =>
      checkAnswers(known, { ...answers, ...changed }, { drive: "run(2);", ...options }),
    compare: (changed: Partial<Answers> = {}, stated: Partial<SealedFacts> = {}) =>
      todaysFacts(known, restated(facts, stated), { ...underToday, ...changed }),
  };
}

export type Analysis = ReturnType<typeof analysisOf>;

/** The first node of the program with the text that is of the kind. */
export function nodeOf<Node extends ts.Node>(
  { known }: Analysis,
  text: string,
  is: (node: ts.Node) => node is Node,
): Node {
  const find = (node: ts.Node): Node | undefined =>
    is(node) && node.getText() === text ? node : ts.forEachChild(node, find);
  const found = find([...known.sources].find(({ fileName }) => fileName === OPTIONS.fileName)!);
  if (!found) throw new Error(`the program has no ${text}`);
  return found;
}

export const analysed = async (source: string): Promise<Analysis> => analysisOf((await observed([source]))[0]!);

/** One line for each place: its text, and what the answers say there. */
export const said = (rows: readonly CensusRow[]): string[] =>
  rows.map(({ text, answer, why }) => `${text}: ${answer} ${why}`.trim()).sort();

export type Place = ReturnType<Answers["accessOf"]>["found"][number];

/** Answers that a test changes by hand: the places of each property are what `places` makes of the real ones. */
export const moved =
  (places: (found: readonly Place[], key: string, analysis: Analysis) => readonly Place[]) =>
  (analysis: Analysis): Partial<Answers> => ({
    accessOf(receiver, key, isRead) {
      const answer = analysis.answers.accessOf(receiver, key, isRead);
      return { ...answer, found: places(answer.found, key, analysis) };
    },
  });

/** A row of a census by hand. `whole`: what stands for the whole text, where `text` is only the start of it. */
export const rowAt = (
  place: string,
  text: string,
  answer: CensusRow["answer"],
  code: CensusRow["code"],
  whole = text,
): CensusRow => ({
  file: "program.ts",
  place,
  text,
  whole,
  code,
  answer,
  asks: "access",
  why: answer === "direct" ? "field" : "no layout",
  facts: "none",
});

/** The lines of a check without the places that they name. */
export const unplaced = (lines: readonly string[]): string[] =>
  lines.map((line) => line.replace(/^program\.ts:[\d:]+: /, ""));
