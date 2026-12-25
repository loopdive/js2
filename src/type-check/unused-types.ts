// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What the missing types of a file cost in a real run: the slow places of a performance report whose times were
// measured (#9476), by the name whose type the compiled code did not use, with what the check of the source tells of it.
import type { PerformanceReport } from "../ir/text/performance-report.js";
import type { CheckedPlace, TypeCheck, TypeState } from "./check-types.js";
import type { Lines } from "./lines.js";

export interface CostlyName {
  /** As the report names it, such as "the property `pos`". */
  readonly what: string;
  /**
   * The share of the measured time of the program, from 0 to 1. The time of a function is split evenly among its slow
   * operations, so this is an estimate within each function.
   */
  readonly time: number;
  readonly operations: number;
  /** The types that the source shows at these places, and the places that each has, the most frequent first. */
  readonly types: readonly {
    readonly type: string;
    readonly state: TypeState;
    readonly operations: number;
  }[];
  /** The lines with the most time, from 1. */
  readonly lines: readonly number[];
}

export interface CostlyNames {
  readonly names: readonly CostlyName[];
  /** What the program does at the slow places for which the report names nothing, with its share of the time. */
  readonly others: readonly { readonly work: string; readonly time: number }[];
}

const LISTED_LINES = 5;

const NAMED = /(?:the (?:property|parameter|variable) )?`([^`]+)`/;

/** The most costly name first; undefined for a report without measured times. */
export function costlyNames(report: PerformanceReport, check: TypeCheck, lines: Lines): CostlyNames | undefined {
  if (!report.functions.some(({ time }) => time)) return undefined;
  const typeAt = typesByLine(check, lines);
  const found = new Map<string, { time: number; operations: number; types: Tally; lines: Tally }>();
  const others: Tally = new Map();
  for (const { time = 0, places } of report.functions) {
    const all = places.reduce((sum, { count }) => sum + count, 0);
    for (const { line, work, reason, count } of places) {
      const share = (time * count) / all;
      const [what, name] = NAMED.exec(reason ?? "") ?? [];
      if (what === undefined || name === undefined) {
        tally(others, work, share);
        continue;
      }
      if (!found.has(what))
        found.set(what, {
          time: 0,
          operations: 0,
          types: new Map(),
          lines: new Map(),
        });
      const entry = found.get(what)!;
      entry.time += share;
      entry.operations += count;
      const place = typeAt(line, name);
      tally(entry.types, place ? `${place.state} ${place.type}` : "", count);
      tally(entry.lines, line, share);
    }
  }
  const names = [...found]
    .map(([what, { time, operations, types, lines: byLine }]) => ({
      what,
      time,
      operations,
      types: ranked(types).flatMap(([key, count]) => {
        const [state, ...type] = (key as string).split(" ");
        return state
          ? [
              {
                state: state as TypeState,
                type: type.join(" "),
                operations: count,
              },
            ]
          : [];
      }),
      lines: ranked(byLine)
        .slice(0, LISTED_LINES)
        .map(([line]) => line as number),
    }))
    .sort((a, b) => b.time - a.time || b.operations - a.operations);
  return {
    names,
    others: ranked(others).map(([work, time]) => ({
      work: work as string,
      time,
    })),
  };
}

type Tally = Map<string | number, number>;

const tally = (counts: Tally, key: string | number, by: number): unknown =>
  counts.set(key, (counts.get(key) ?? 0) + by);

const ranked = (counts: Tally): [string | number, number][] => [...counts].sort(([, a], [, b]) => b - a);

/** The value that a name, or a property of that name, has on a line. */
function typesByLine({ places }: TypeCheck, lines: Lines): (line: number, name: string) => CheckedPlace | undefined {
  const byName = new Map<string, CheckedPlace>();
  for (const place of places) {
    if (place.name === undefined || place.kind === "result") continue;
    const key = `${lines.positionAt(place.end).line + 1} ${place.name}`;
    if (!byName.has(key)) byName.set(key, place);
  }
  return (line, name) => byName.get(`${line} ${name}`);
}
