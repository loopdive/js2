// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9476) A performance report as text for the terminal.

import { formatUnknowns } from "./unknowns.js";
import type { PerformanceReport, ReportedFunction, ReportedPlace, ReportedTotal } from "./performance-report.js";
import { percent } from "./source-place.js";

const FUNCTIONS = 20;
const PLACES = 5;
const TOTALS = 10;

const padded = (share: number): string => percent(share).padStart(8);
const counted = (count: number, what: string): string => `${count} ${what}${count === 1 ? "" : "s"}`;
const heading = ({ file, line, name }: ReportedFunction): string => `${name} (${file}:${line})`;
const isMeasured = ({ functions }: PerformanceReport): boolean => functions.some(({ time }) => time !== undefined);
const slowCount = ({ functions }: PerformanceReport): number =>
  functions.filter(({ placeCount }) => placeCount > 0).length;

function placeLines({ line, work, reason, fix, count }: ReportedPlace): string[] {
  const times = count > 1 ? ` (${count} times)` : "";
  const because = reason ? `, because ${reason}` : "";
  return [`${" ".repeat(12)}line ${line}: ${work}${times}${because}`, ...(fix ? [`${" ".repeat(14)}fix: ${fix}`] : [])];
}

const totalLines = (title: string, totals: readonly ReportedTotal[]): string[] => [
  "",
  title,
  ...totals.slice(0, TOTALS).map(({ name, count, cost }) => `${padded(cost)}  ${name} (${counted(count, "place")})`),
];

function omitted(rest: number, what: string): string[] {
  return rest > 0 ? [`${" ".repeat(10)}and ${counted(rest, `more ${what}`)}`] : [];
}

/**
 * (#9513) `types: 8 % proven, 20 % guessed, 72 % dynamic`, rounded so that they make 100 % together. Empty for a program
 * without an operation that needs a type.
 */
function typeShares({ types: { proven, guessed, dynamic } }: PerformanceReport): string {
  const all = proven + guessed + dynamic;
  if (all === 0) return "";
  const [first, second] = [proven, proven + guessed].map((count) => Math.round((count / all) * 100)) as [
    number,
    number,
  ];
  return `types: ${first} % proven, ${second - first} % guessed, ${100 - second} % dynamic; `;
}

/** What the three words mean, and what they are a share of. */
function typeLines({ types: { proven, guessed, dynamic } }: PerformanceReport): string[] {
  return [
    `The shares are of the ${counted(proven + guessed + dynamic, "operation")} in the source that need to know a type.`,
    "Guessed: a check at run time leads to code for one type. Dynamic: each run finds out what the value is.",
  ];
}

/** One line for the end of a compile. */
export function performanceSummary(report: PerformanceReport): string {
  const slow = slowCount(report);
  if (slow === 0) {
    const { guessed, dynamic } = report.types;
    return guessed + dynamic === 0 ? "every type is proven" : `${typeShares(report)}no slow place`;
  }
  const places = report.functions.reduce((sum, { placeCount }) => sum + placeCount, 0);
  return `${typeShares(report)}${slow} of ${report.functionCount} functions decide at run time what the compiler could not prove (${counted(places, "place")})`;
}

export function formatPerformanceReport(report: PerformanceReport): string {
  return `${report.unknowns ? `${formatUnknowns(report.unknowns)}\n` : ""}${formatFunctions(report)}`;
}

function formatFunctions(report: PerformanceReport): string {
  if (slowCount(report) === 0) return `performance: ${performanceSummary(report)}\n`;
  const measured = isMeasured(report);
  const functions = report.functions.filter(({ time, placeCount }) => (measured ? time! > 0 : placeCount > 0));
  return `${[
    `performance: ${performanceSummary(report)}`,
    "",
    ...typeLines(report),
    "",
    measured
      ? "Functions by measured time, each with the helpers of the compiler that it calls:"
      : "Functions by estimated cost. This is not measured: --cpu-profile adds the time of a real run.",
    ...functions
      .slice(0, FUNCTIONS)
      .flatMap((fn) => [
        `${padded(fn.time ?? fn.cost)}  ${heading(fn)}`,
        ...fn.places.slice(0, PLACES).flatMap(placeLines),
        ...omitted(fn.placeCount - fn.places.slice(0, PLACES).reduce((sum, { count }) => sum + count, 0), "place"),
      ]),
    ...omitted(functions.length - FUNCTIONS, "function"),
    ...totalLines("What has no proven type, by estimated cost:", report.unproven),
    ...totalLines("What happens at run time instead, by estimated cost:", report.work),
  ].join("\n")}\n`;
}
