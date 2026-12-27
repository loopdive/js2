// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The figures of a corpus run, from its rows. Pure. */
import { gapKind } from "../ir-census/gap-kind.mjs";

export interface Call {
  readonly call: string;
  readonly ok: boolean;
  /** How the call ended without a result: a thrown value, a trap or an abort. */
  readonly stopped?: string;
  readonly expected?: string;
  readonly got?: string;
}

/** A package's row; one lost to a timeout or a crash has a `status` and no calls. */
export interface Row {
  readonly file: string;
  readonly compileMs?: number;
  readonly refusal?: { readonly detail: string; readonly file?: string; readonly line?: number };
  readonly calls?: readonly Call[];
  readonly status?: string;
  readonly error?: string;
}

/** Whether the call ended with another result than in Node, the one failure a program does not notice. */
const isWrong = ({ ok, got }: Call): boolean => !ok && got !== undefined;

const passes = ({ calls }: Row): boolean => calls !== undefined && calls.every(({ ok }) => ok);

/** The first reason a package is not right. */
function reasonOf(row: Row): string {
  if (row.refusal) return `refused: ${gapKind(row.refusal.detail)}`;
  const failed = row.calls?.find(({ ok }) => !ok);
  if (!failed) return `${row.status}: ${row.error}`;
  return failed.stopped === undefined ? "wrong answer" : gapKind(failed.stopped);
}

export function renderSummary(rows: readonly Row[]): string {
  const calls = rows.flatMap((row) => row.calls ?? []);
  const wrongPackages = rows.filter((row) => row.calls?.some(isWrong));
  const reasons = new Map<string, string[]>();
  for (const row of rows.filter((candidate) => !passes(candidate)))
    reasons.set(reasonOf(row), [...(reasons.get(reasonOf(row)) ?? []), row.file]);
  return [
    `packages with every call right: ${rows.filter(passes).length}/${rows.length}`,
    `calls right:                    ${calls.filter(({ ok }) => ok).length}/${calls.length}`,
    `wrong answers:                  ${calls.filter(isWrong).length} in ${wrongPackages.length} packages`,
    "",
    ...[...reasons]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([reason, names]) => `${String(names.length).padStart(4)}  ${reason}\n      ${names.join(", ")}`),
  ].join("\n");
}

/** One package of the published results. `stops`: it compiles, and a call ends in an error. */
export interface PublishedPackage {
  readonly name: string;
  readonly version: string;
  readonly outcome: "matches" | "stops" | "wrong" | "refused";
  readonly matched: number;
  readonly total: number;
  readonly error: string | null;
}

const ERROR_LIMIT = 300;

/** How a package fares, and its first error. A package lost to the time limit has no program either: `refused`. */
function outcomeOf(row: Row): Pick<PublishedPackage, "outcome" | "error"> {
  if (row.refusal) return { outcome: "refused", error: row.refusal.detail };
  if (!row.calls) return { outcome: "refused", error: `${row.status}: ${row.error}` };
  const failed = row.calls.filter(({ ok }) => !ok);
  if (failed.length === 0) return { outcome: "matches", error: null };
  const wrong = failed.find(({ stopped }) => stopped === undefined);
  return wrong
    ? { outcome: "wrong", error: `${wrong.call} gives ${wrong.got}, in Node ${wrong.expected}` }
    : { outcome: "stops", error: failed[0]!.stopped! };
}

/** The published rows, by name; `corpus` gives a package's version and number of calls. */
export function publishedPackages(
  rows: readonly Row[],
  corpus: (name: string) => { version: string; total: number },
): PublishedPackage[] {
  return rows
    .map((row) => {
      const { version, total } = corpus(row.file);
      const { outcome, error } = outcomeOf(row);
      const matched = row.calls?.filter(({ ok }) => ok).length ?? 0;
      const line = error?.replaceAll(/\s+/g, " ").slice(0, ERROR_LIMIT) ?? null;
      return { name: row.file, version, outcome, matched, total, error: line };
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The calls of `rows` for which `holds`, each with its package. */
const callsWhere = (rows: readonly Row[], holds: (call: Call) => boolean): string[] =>
  rows.flatMap((row) => (row.calls ?? []).filter(holds).map(({ call }) => `${row.file}: ${call}`));

const hasProgram = ({ calls, refusal }: Row): boolean => calls !== undefined && refusal === undefined;

/** The packages of `before` with a program that have none in `after`, each with the reason: refused, or out of time. */
export function lostPrograms(before: readonly Row[], after: readonly Row[]): string[] {
  const had = new Set(before.filter(hasProgram).map(({ file }) => file));
  return after.filter((row) => had.has(row.file) && !hasProgram(row)).map((row) => `${row.file}: ${reasonOf(row)}`);
}

/** The calls of the packages both runs measured that `before` gets right and `after` does not. */
export function lostCalls(before: readonly Row[], after: readonly Row[]): string[] {
  const measured = new Set(after.map(({ file }) => file));
  const right = new Set(callsWhere(after, ({ ok }) => ok));
  return callsWhere(
    before.filter(({ file }) => measured.has(file)),
    ({ ok }) => ok,
  ).filter((call) => !right.has(call));
}

/** The calls with a wrong answer in `after` that had none in `before`: right there, stopped or refused. */
export function newWrongAnswers(before: readonly Row[], after: readonly Row[]): string[] {
  const measured = new Set(before.map(({ file }) => file));
  const known = new Set(callsWhere(before, isWrong));
  return callsWhere(
    after.filter(({ file }) => measured.has(file)),
    isWrong,
  ).filter((call) => !known.has(call));
}
