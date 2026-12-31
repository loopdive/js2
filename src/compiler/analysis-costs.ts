// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9974) Finds the code behind the work of the type analysis (`ir/text/analysis-costs.ts`).
import type { AnalysisWork } from "../ir/analysis/object-flow/analysis-work.js";
import { isFunction } from "../ir/analysis/object-flow/source-index.js";
import type { AnalysisCost, AnalysisCosts } from "../ir/text/analysis-costs.js";
import type { SourcePlace } from "../ir/text/source-place.js";
import { ts } from "../ts-api.js";
import { placeOf } from "./source-places.js";

/** Below this, in the units of `AnalysisWork`, the whole analysis takes about a tenth of a second. */
const NOTICEABLE = 50_000;
const LEAST_SHARE = 0.05;
/** Code that takes no more than its size lets one expect is not worth a line. */
const TIMES_ITS_SIZE = 2;

const lengthOf = (node: ts.Node): number => node.end - node.getStart();
const sumOf = (numbers: Iterable<number>): number => [...numbers].reduce((sum, each) => sum + each, 0);

/** The innermost function around `node`, the statement at the top of the file, or the file for what nothing in it does. */
const unitOf = (node: ts.Node): ts.Node =>
  ts.findAncestor(node, (each) => isFunction(each) || each.parent === undefined || ts.isSourceFile(each.parent))!;

/** How long the code of each function is without the functions in it. */
function ownLengths(source: ts.SourceFile): Map<ts.Node, number> {
  const lengths = new Map<ts.Node, number>();
  const visit = (node: ts.Node, unit: ts.Node | undefined): void => {
    const isUnit = !unit || isFunction(node);
    if (isUnit) {
      lengths.set(node, lengthOf(node));
      if (unit) lengths.set(unit, lengths.get(unit)! - lengthOf(node));
    }
    ts.forEachChild(node, (child) => visit(child, isUnit ? node : unit));
  };
  for (const statement of source.statements) visit(statement, undefined);
  return lengths;
}

/** Whether `at` is `Object.defineProperty(object, name, descriptor)`, or a helper like it, with a name to write out. */
const takesName = (at: ts.Node): boolean =>
  ts.isCallExpression(at) && at.arguments.length === 3 && !ts.isStringLiteralLike(at.arguments[1]!);

function accessorCost(at: ts.Node, share: number, knowsNames: boolean): AnalysisCost {
  const place = placeOf(at);
  if (knowsNames)
    return { what: "reading or storing these properties runs the functions that this defines for them", place, share };
  const what = "js2 can not tell the names of the properties that this defines, so many others may run their functions";
  return { what, place, share, fix: takesName(at) ? "write out the names" : undefined };
}

/** The work of the expressions by the function that they are in. */
function workByUnit(byExpression: AnalysisWork["byExpression"]): Map<ts.Node, number> {
  const byUnit = new Map<ts.Node, number>();
  for (const [at, work] of byExpression) {
    const unit = unitOf(at);
    byUnit.set(unit, (byUnit.get(unit) ?? 0) + work);
  }
  return byUnit;
}

/** `sources`: the files that the analysis has followed. */
export function analysisCosts(
  work: AnalysisWork,
  sources: readonly ts.SourceFile[],
  isOverLimit: boolean,
): AnalysisCosts {
  const byUnit = workByUnit(work.byExpression);
  const whole = sumOf(byUnit.values()) + sumOf(work.byDefinition.values());
  if (whole < NOTICEABLE) return { costs: [], isOverLimit };
  const lengths = new Map(sources.flatMap((source) => [...ownLengths(source)]));
  const text = sumOf(lengths.values());
  const functions = [...byUnit]
    .filter(([unit]) => !ts.isSourceFile(unit))
    .map(
      ([unit, units]): AnalysisCost => ({
        what: "following the values through this code takes more work than other code of its size",
        place: placeOf(unit),
        share: units / whole,
        ofSource: lengths.get(unit)! / text,
      }),
    );
  const accessors = [...work.byDefinition].map(([at, units]) => accessorCost(at, units / whole, work.knowsNames(at)));
  const costs = [...functions, ...accessors]
    .filter(({ share, ofSource = 0 }) => share >= LEAST_SHARE && share >= ofSource * TIMES_ITS_SIZE)
    .sort((a, b) => b.share - a.share);
  return { costs, isOverLimit };
}

/** The costs at their places in what the author wrote, as `written` gives them. */
export const writtenCosts = (
  { costs, isOverLimit }: AnalysisCosts,
  written: (place: SourcePlace) => SourcePlace | undefined,
): AnalysisCosts => ({
  isOverLimit,
  costs: costs.flatMap((cost) => {
    const place = written(cost.place);
    return place ? [{ ...cost, place }] : [];
  }),
});
