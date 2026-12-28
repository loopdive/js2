// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9476) What the author of a program learns about its speed: which types the compiler could not prove, what the program
// does at run time instead, and in which functions. Data only: the command line prints it and the website shows it.

import type { SlowSpot, SourceFunction } from "./slow-spots.js";
import type { UnknownsReport } from "./unknowns.js";
import { proofCounts, type ProvenOperation, type TypeProof } from "./type-proofs.js";

export const PERFORMANCE_REPORT_SCHEMA_VERSION = 1 as const;

/** A part of the whole, from 0 to 1. */
type Share = number;

export type ReportedPlace = Pick<SlowSpot, "line" | "work" | "reason" | "fix" | "count">;

export interface WasmFunction {
  readonly name: string;
  readonly offset: number;
}

export interface ReportedFunction {
  readonly file: string;
  readonly line: number;
  readonly name: string;
  /** The functions of the module before wasm-opt that it became, by where their code begins in the file. */
  readonly wasmFunctions: readonly WasmFunction[];
  /** Of the estimated cost of all slow places. */
  readonly cost: Share;
  /** Of the measured time of the program's own functions, each with the helpers that it called. */
  readonly time?: Share;
  /** How many slow places it has. `places` lists the most costly of them. */
  readonly placeCount: number;
  readonly places: readonly ReportedPlace[];
}

export interface ReportedTotal {
  readonly name: string;
  readonly count: number;
  readonly cost: Share;
}

export interface PerformanceReport {
  readonly schemaVersion: typeof PERFORMANCE_REPORT_SCHEMA_VERSION;
  /** (#9513) How many of the operations that need to know a type have which answer. */
  readonly types: Readonly<Record<TypeProof, number>>;
  readonly functionCount: number;
  /** The functions with a slow place or measured time, by time where it was measured, otherwise by estimated cost. */
  readonly functions: readonly ReportedFunction[];
  /** What the program does at run time because a type is not proven. */
  readonly work: readonly ReportedTotal[];
  /** What has no proven type, the most costly first. */
  readonly unproven: readonly ReportedTotal[];
  /** (#9864) Where the program stops being known, for a compile that asks for it. */
  readonly unknowns?: UnknownsReport;
}

const LISTED_PLACES = 20;
const LISTED_UNPROVEN = 50;

/** `part` of `whole`, to a hundredth of a percent. */
export const roundedShare = (part: number, whole: number): Share =>
  whole === 0 ? 0 : Math.round((part / whole) * 1e4) / 1e4;
export const costOf = (spots: readonly SlowSpot[]): number => spots.reduce((sum, { cost }) => sum + cost, 0);

function totals(
  functions: readonly SourceFunction[],
  nameOf: (spot: SlowSpot, fn: SourceFunction) => string | undefined,
  whole: number,
): ReportedTotal[] {
  const sums = new Map<string, { count: number; cost: number }>();
  for (const fn of functions) {
    for (const spot of fn.spots) {
      const name = nameOf(spot, fn);
      if (name === undefined) continue;
      const sum = sums.get(name) ?? { count: 0, cost: 0 };
      sums.set(name, { count: sum.count + spot.count, cost: sum.cost + spot.cost });
    }
  }
  return [...sums]
    .sort(([, a], [, b]) => b.cost - a.cost)
    .map(([name, { count, cost }]) => ({ name, count, cost: roundedShare(cost, whole) }));
}

/** A property has one name in the whole program, a parameter or a variable only in its function. */
const unprovenName = ({ unproven }: SlowSpot, { name }: SourceFunction): string | undefined =>
  unproven === undefined || unproven.includes("the property ") ? unproven : `${unproven} in ${name}`;

/** `wasmFunction` finds the code of a function of the IR, if the module still has it. */
export function performanceReport(
  functions: readonly SourceFunction[],
  operations: readonly Pick<ProvenOperation, "proof">[],
  wasmFunction: (part: SourceFunction["parts"][number]) => WasmFunction | undefined,
): PerformanceReport {
  const whole = costOf(functions.flatMap(({ spots }) => spots));
  const rows = functions.map(
    ({ file, line, name, parts, spots }): ReportedFunction => ({
      file,
      line,
      name,
      wasmFunctions: parts.map(wasmFunction).filter((found) => found !== undefined),
      cost: roundedShare(costOf(spots), whole),
      placeCount: spots.reduce((sum, { count }) => sum + count, 0),
      places: spots
        .slice(0, LISTED_PLACES)
        .map(({ line, work, reason, fix, count }) => ({ line, work, reason, fix, count })),
    }),
  );
  return {
    schemaVersion: PERFORMANCE_REPORT_SCHEMA_VERSION,
    types: proofCounts(operations),
    functionCount: functions.length,
    functions: rows.sort((a, b) => b.cost - a.cost),
    work: totals(functions, ({ work }) => work, whole),
    unproven: totals(functions, unprovenName, whole).slice(0, LISTED_UNPROVEN),
  };
}
