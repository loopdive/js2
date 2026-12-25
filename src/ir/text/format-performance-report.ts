// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9476) A performance report as text for the terminal.

import type { PerformanceReport, ReportedFunction, ReportedPlace, ReportedTotal } from "./performance-report.js";

const FUNCTIONS = 20;
const PLACES = 5;
const TOTALS = 10;

const percent = (share: number): string => `${(share * 100).toFixed(1)} %`.padStart(8);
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
  ...totals.slice(0, TOTALS).map(({ name, count, cost }) => `${percent(cost)}  ${name} (${counted(count, "place")})`),
];

function omitted(rest: number, what: string): string[] {
  return rest > 0 ? [`${" ".repeat(10)}and ${counted(rest, `more ${what}`)}`] : [];
}

/** One line for the end of a compile. */
export function performanceSummary(report: PerformanceReport): string {
  const slow = slowCount(report);
  if (slow === 0) return "every type is proven";
  const places = report.functions.reduce((sum, { placeCount }) => sum + placeCount, 0);
  return `${slow} of ${report.functionCount} functions decide at run time what the compiler could not prove (${counted(places, "place")})`;
}

export function formatPerformanceReport(report: PerformanceReport): string {
  if (slowCount(report) === 0) return `performance: ${performanceSummary(report)}\n`;
  const measured = isMeasured(report);
  const functions = report.functions.filter(({ time, placeCount }) => (measured ? time! > 0 : placeCount > 0));
  return `${[
    `performance: ${performanceSummary(report)}`,
    "",
    measured
      ? "Functions by measured time, each with the helpers of the compiler that it calls:"
      : "Functions by estimated cost. This is not measured: --cpu-profile adds the time of a real run.",
    ...functions
      .slice(0, FUNCTIONS)
      .flatMap((fn) => [
        `${percent(fn.time ?? fn.cost)}  ${heading(fn)}`,
        ...fn.places.slice(0, PLACES).flatMap(placeLines),
        ...omitted(fn.placeCount - fn.places.slice(0, PLACES).reduce((sum, { count }) => sum + count, 0), "place"),
      ]),
    ...omitted(functions.length - FUNCTIONS, "function"),
    ...totalLines("What has no proven type, by estimated cost:", report.unproven),
    ...totalLines("What happens at run time instead, by estimated cost:", report.work),
  ].join("\n")}\n`;
}
