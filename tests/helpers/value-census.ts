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
import type { SealedFacts } from "../../src/ir/classes/sealed-facts.js";
import { compile, requiredPreparedPerformanceReport } from "../../src/test262/test262-prepared-entry.js";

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

/** `run` and `compare` take the answers, and the facts, that a test changes by hand. A program is driven by `run(2)`. */
export function analysisOf({ analysis, program, result }: Compiled) {
  const { known, isVector, facts } = analysis!;
  const answers = answersOf(known, isVector);
  return {
    known,
    facts,
    answers,
    rows: censusOf(analysis!, program, answers),
    reported: requiredPreparedPerformanceReport(result)!.types,
    run: (changed: Partial<Answers> = {}, options: Partial<RunOptions> = {}) =>
      checkAnswers(known, { ...answers, ...changed }, { drive: "run(2);", ...options }),
    compare: (changed: Partial<Answers> = {}, stated: Partial<SealedFacts> = {}) =>
      todaysFacts(known, { ...facts, ...stated }, { ...answers, ...changed }),
  };
}

export type Analysis = ReturnType<typeof analysisOf>;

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

/** A row of a census by hand. */
export const rowAt = (
  place: string,
  text: string,
  answer: CensusRow["answer"],
  code: CensusRow["code"],
): CensusRow => ({
  file: "program.ts",
  place,
  text,
  code,
  answer,
  asks: "access",
  why: answer === "direct" ? "field" : "no layout",
  facts: "none",
});

export const CONSTRUCTORS = `
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.norm = function () { return this.x * this.x + this.y * this.y; };
function Circle(center, radius) { this.center = center; this.radius = radius; }
Circle.prototype.area = function () { return 3 * this.radius * this.radius; };
function sum(points) {
  var total = 0;
  for (var i = 0; i < points.length; i++) total += points[i].norm();
  return total;
}
export function run(reps: number): number {
  var points = [new Point(1, 2), new Point(3, 4)];
  var circle = new Circle(points[0], 2);
  var total = 0;
  for (var r = 0; r < reps; r++) total += sum(points) + circle.area() + (circle instanceof Circle ? 1 : 0);
  return total;
}
`;
