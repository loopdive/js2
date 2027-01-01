// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The census of a program as numbers: how many places the finished code proves, how many the answers name a
// form for, and where the two differ.
import type { CensusRow } from "./census.mts";

export interface Sums {
  readonly places: number;
  /** Proven in the finished code. */
  readonly code: number;
  /** The answers name one form; one for each kind of value that gets there; one for some of them. */
  readonly direct: number;
  readonly several: number;
  readonly partly: number;
  /** They know every value, and none has a form; they do not know every value; they know that none gets there. */
  readonly closed: number;
  readonly open: number;
  readonly unreached: number;
  /** Proven in the code where the answers name no form: what the prototype still has to explain. */
  readonly onlyCode: number;
  /** A form where the code does not prove, with and without a statement of today's facts there. */
  readonly onlyAnswerWithFacts: number;
  readonly onlyAnswer: number;
}

const hasForm = ({ answer }: CensusRow): boolean => answer === "direct" || answer === "several";
const lacksForm = ({ answer }: CensusRow): boolean => answer === "partly" || answer === "closed" || answer === "open";
const isProven = ({ code }: CensusRow): boolean => code === "proven";
const isOnlyCode = (row: CensusRow): boolean => isProven(row) && lacksForm(row);
const isOnlyAnswer = (row: CensusRow): boolean => hasForm(row) && !isProven(row);

/** The places that the finished code still has: the rest is code that the compiler left out. */
export const compiled = (rows: readonly CensusRow[]): readonly CensusRow[] =>
  rows.filter(({ code }) => code !== "removed");

export function sumsOf(all: readonly CensusRow[]): Sums {
  const rows = compiled(all);
  const count = (holds: (row: CensusRow) => boolean): number => rows.filter(holds).length;
  return {
    places: rows.length,
    code: count(isProven),
    direct: count(({ answer }) => answer === "direct"),
    several: count(({ answer }) => answer === "several"),
    partly: count(({ answer }) => answer === "partly"),
    closed: count(({ answer }) => answer === "closed"),
    open: count(({ answer }) => answer === "open"),
    unreached: count(({ answer }) => answer === "unreached"),
    onlyCode: count(isOnlyCode),
    onlyAnswerWithFacts: count((row) => isOnlyAnswer(row) && row.facts !== "none"),
    onlyAnswer: count((row) => isOnlyAnswer(row) && row.facts === "none"),
  };
}

const COLUMNS: readonly (readonly [keyof Sums, string])[] = [
  ["places", "places"],
  ["code", "code"],
  ["direct", "one form"],
  ["several", "several"],
  ["partly", "partly"],
  ["closed", "no form"],
  ["open", "open"],
  ["unreached", "unreached"],
  ["onlyCode", "code only"],
  ["onlyAnswerWithFacts", "form only, facts"],
  ["onlyAnswer", "form only"],
];

const totalOf = (all: readonly Sums[]): Sums =>
  Object.fromEntries(COLUMNS.map(([key]) => [key, all.reduce((sum, sums) => sum + sums[key], 0)])) as unknown as Sums;

/** ` (12 %)`, and nothing of nothing. */
export const share = (count: number, of: number): string => (of === 0 ? "" : ` (${Math.round((100 * count) / of)} %)`);

/** One line for each program, and one for all of them. */
export function tableOf(programs: ReadonlyMap<string, Sums>): string {
  const lines = [...programs, ["all", totalOf([...programs.values()])] as const].map(([name, sums]) => [
    name,
    ...COLUMNS.map(([key]) => `${sums[key]}${key === "places" ? "" : share(sums[key], sums.places)}`),
  ]);
  const cells = [["program", ...COLUMNS.map(([, title]) => title)], ...lines];
  const widths = cells[0]!.map((_, column) => Math.max(...cells.map((line) => line[column]!.length)));
  const padded = (line: readonly string[]): string =>
    line.map((cell, column) => cell.padEnd(widths[column]!)).join("  ");
  return cells.map((line) => padded(line).trimEnd()).join("\n");
}

/** How many lines of one list are printed; `--json` writes all. */
const MOST_LISTED = 40;

/** A head with the first lines of what it counts below it. */
export const listed = (head: string, lines: readonly string[]): string[] => [
  head,
  ...lines.slice(0, MOST_LISTED).map((line) => `  ${line}`),
];

/** How many reasons of one kind of difference are listed. */
const MOST_REASONS = 12;

/** The rows of one kind of difference, most frequent reason first: `pick` names the rows. */
export function reasonsOf(rows: readonly CensusRow[], pick: (row: CensusRow) => boolean): string {
  const counts = new Map<string, { count: number; example: CensusRow }>();
  for (const row of compiled(rows).filter(pick)) {
    const reason = `${row.asks}: ${row.why}`;
    const found = counts.get(reason);
    counts.set(reason, { count: (found?.count ?? 0) + 1, example: found?.example ?? row });
  }
  return [...counts]
    .sort(([, one], [, other]) => other.count - one.count)
    .slice(0, MOST_REASONS)
    .map(
      ([reason, { count, example }]) =>
        `${String(count).padStart(6)}  ${reason}   e.g. ${example.place} ${example.text}`,
    )
    .join("\n");
}

export const DIFFERENCES: Readonly<Record<string, (row: CensusRow) => boolean>> = {
  "proven in the code, no form in the answers": isOnlyCode,
  "a form in the answers, not proven in the code": isOnlyAnswer,
  "no form in the answers": lacksForm,
};
