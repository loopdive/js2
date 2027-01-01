// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What each check of a program says on the command line, and which of them fail the command: the run of the
// program, today's facts, and the compiler's own report.
import type { PerformanceReport } from "../../../src/ir/text/performance-report.ts";
import type { TypeProof } from "../../../src/ir/text/type-proofs.ts";
import type { CensusRow } from "./census.mts";
import type { RunCheck } from "./run-check.mts";
import { share } from "./table.mts";
import type { Times } from "./times.mts";
import type { FactsCheck } from "./todays-facts.mts";

/** How many lines of one check of a program are printed; `--json` writes all. */
const MOST_LISTED = 40;

/** What one check says of a program: its lines, and why the command fails with it. */
export interface Said {
  readonly lines: readonly string[];
  readonly failure?: string;
}

export const listed = (head: string, lines: readonly string[]): string[] => [
  head,
  ...lines.slice(0, MOST_LISTED).map((line) => `  ${line}`),
];

export function runSaid({ probes, reached, checked, wrong, errors, thrown, stopped }: RunCheck): Said {
  const faults = [
    wrong.length > 0 ? `${wrong.length} claims broken` : undefined,
    errors.length > 0 ? `the check threw at ${errors.length} places` : undefined,
    thrown,
    stopped ? "the run was stopped at its time limit" : undefined,
  ].filter((fault) => fault !== undefined);
  const head = `run: ${reached} of ${probes} values with a claim were reached, ${checked} of them could break it`;
  return {
    lines: listed(faults.length > 0 ? `${head}; ${faults.join("; ")}` : head, [...wrong, ...errors]),
    failure: faults.join("; ") || undefined,
  };
}

export function factsSaid({ stated, withoutReceiver, different, more }: FactsCheck): Said {
  const head = `today's facts state ${stated} accesses, calls and new, ${withoutReceiver} of them with no receiver to ask the flow for`;
  return {
    lines: listed(`${head}; the answers differ at ${different.length} and say more at ${more.length}`, different),
    failure: different.length > 0 ? `the answers differ from today's facts at ${different.length} places` : undefined,
  };
}

/** Whether the census reads the finished code as the compiler's own report does: the same count for each proof. */
export function reportSaid(rows: readonly CensusRow[], reported: PerformanceReport["types"]): Said {
  const counts = (Object.keys(reported) as TypeProof[]).map((proof) => ({
    proof,
    census: rows.filter(({ code }) => code === proof).length,
    report: reported[proof],
  }));
  const differing = counts.filter(({ census, report }) => census !== report);
  const all = counts.map(({ proof, census }) => `${census} ${proof}`).join(", ");
  if (differing.length === 0) return { lines: [`the census and the compiler's report both count ${all}`] };
  const each = differing.map(({ proof, census, report }) => `${proof} ${census} against ${report}`).join(", ");
  return {
    lines: [`the census counts ${all}; the compiler's report counts otherwise: ${each}`],
    failure: `the census and the compiler's report count differently: ${each}`,
  };
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export function timesLine({ all, compiler, collector, flow, facts, factsInFlow }: Times): string {
  const ofCompiler = (ms: number): string => `${seconds(ms)}${share(ms, compiler)}`;
  return (
    `times: the compiler ran ${seconds(compiler)} of the command's ${seconds(all)} (collector ${seconds(collector)}); ` +
    `of the compiler's time, the flow ${ofCompiler(flow)}, stating today's facts ${ofCompiler(facts)}, ` +
    `${seconds(factsInFlow)} of that in the flow`
  );
}
