// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The figures of a run, from its rows. Pure. */
import { isMeasured, type Status, STATUSES, type Verdict } from "./verdict.mts";

export interface Row extends Verdict {
  readonly file: string;
  readonly missingModules?: readonly string[];
  /** The compiler's own first refusal, also where a missing module decided the verdict. */
  readonly refusal?: string;
}

type Tally = readonly (readonly [name: string, files: number])[];

export interface Summary {
  readonly files: number;
  readonly inScope: number;
  /** Files of the list without a measured verdict. */
  readonly unmeasured: number;
  readonly counts: Readonly<Record<Status, number>>;
  readonly passRateAll: string;
  readonly passRateInScope: string;
  readonly refusalReasons: Tally;
  readonly compilerRefusals: Tally;
  readonly missingModules: Tally;
}

const TOP = 15;

function tally(names: Iterable<string>): Tally {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, TOP);
}

const rate = (part: number, whole: number): string =>
  `${part}/${whole} (${whole === 0 ? "0.0" : ((100 * part) / whole).toFixed(1)} %)`;

/** The figures over `files`; rows of other files are ignored. */
export function summarize(files: readonly string[], allRows: readonly Row[]): Summary {
  const rowOf = new Map(allRows.filter(isMeasured).map((row) => [row.file, row]));
  const rows = files.flatMap((file) => rowOf.get(file) ?? []);
  const counts = Object.fromEntries(
    STATUSES.map((status) => [status, rows.filter((row) => row.status === status).length]),
  ) as Record<Status, number>;
  const applicable = files.length - counts["platform-skip"];
  const inScope = applicable - counts["out-of-scope"];
  return {
    files: files.length,
    inScope,
    unmeasured: files.length - rows.length,
    counts,
    passRateAll: rate(counts.pass, applicable),
    passRateInScope: rate(counts.pass, inScope),
    refusalReasons: tally(rows.filter((row) => row.status === "compile-refusal").map((row) => row.reason ?? "")),
    compilerRefusals: tally(rows.flatMap((row) => row.refusal ?? [])),
    missingModules: tally(rows.flatMap((row) => row.missingModules ?? [])),
  };
}

export function renderSummary(summary: Summary): string {
  const section = (title: string, rows: Tally) =>
    [`\n${title}`, ...rows.map(([name, files]) => `${String(files).padStart(6)}  ${name}`)].join("\n");
  return [
    `pass, applicable: ${summary.passRateAll}`,
    `pass, in scope:   ${summary.passRateInScope}`,
    `unmeasured:       ${summary.unmeasured}`,
    ...STATUSES.map((status) => `${`${status}:`.padEnd(18)}${summary.counts[status]}`),
    section("Why files are refused (first reason)", summary.refusalReasons),
    section("The compiler's own first refusal", summary.compilerRefusals),
    section("Modules every load needs that js2 does not provide", summary.missingModules),
  ].join("\n");
}
