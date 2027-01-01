// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What each check of a program says on the command line, and which of them fail the command: the run of the
// program, today's facts, and the compiler's own report.
import type { PerformanceReport } from "../../../src/ir/text/performance-report.ts";
import type { TypeProof } from "../../../src/ir/text/type-proofs.ts";
import type { CensusRow } from "./census.mts";
import type { RunCheck } from "./run-check.mts";
import { listed } from "./table.mts";
import type { FactsCheck } from "./todays-facts.mts";

/** What one check says of a program: its lines, and why the command fails with it. */
export interface Said {
  readonly lines: readonly string[];
  readonly failure?: string;
}

/** A run that looked at nothing shows nothing: it fails like one that breaks a claim. */
export function runSaid(run: RunCheck): Said {
  const { places, placesChecked, probes, reached, checked, byFieldsAlone, wrong, errors, thrown, stopped } = run;
  const faults = [
    wrong.length > 0 ? `${wrong.length} claims broken` : undefined,
    errors.length > 0 ? `the check threw at ${errors.length} places` : undefined,
    thrown,
    stopped ? "the run was stopped at its time limit" : undefined,
    checked === 0 && !thrown ? "no value of the run could break a claim" : undefined,
  ].filter((fault) => fault !== undefined);
  const head =
    `run: at ${placesChecked} of ${places} places with a claim, a value could break it ` +
    `(${reached} of ${probes} values reached, ${checked} of them telling); ` +
    `${byFieldsAlone} objects were told by their fields alone`;
  return {
    lines: listed(faults.length > 0 ? `${head}; ${faults.join("; ")}` : head, [...wrong, ...errors]),
    failure: faults.join("; ") || undefined,
  };
}

export function factsSaid({ stated, notCompared, withoutReceiver, different, more }: FactsCheck): Said {
  const parts = Object.entries(stated).map(
    ([part, count]) => `${count} ${part}${part in notCompared ? " (not compared)" : ""}`,
  );
  const head = `today's facts state ${parts.join(", ")}; ${withoutReceiver} accesses have no receiver to ask the flow for`;
  return {
    lines: listed(`${head}; the answers differ at ${different.length} and say more at ${more.length}`, different),
    failure: different.length > 0 ? `the answers differ from today's facts at ${different.length} places` : undefined,
  };
}

/**
 * Whether the census reads the finished code as the compiler's own report does: the same count for each proof. Both
 * read the code with one function, so this shows that the census is of the same compile and the same places, and not
 * that the reading is right.
 */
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
