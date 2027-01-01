// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What each check of a program says on the command line, and which of them fail the command: the run of the
// program, today's facts, the compiler's own report, and another spelling.
import type { PerformanceReport } from "../../../src/ir/text/performance-report.ts";
import type { TypeProof } from "../../../src/ir/text/type-proofs.ts";
import type { CensusRow } from "./census.mts";
import type { RunCheck } from "./run-check.mts";
import type { Spelling } from "./spellings.mts";
import { NOT_COMPARED, STATED_ALONE } from "./stated-facts.mts";
import type { FactsCheck } from "./todays-facts.mts";

/** What one check says of a program: its lines, and why the command fails with it. */
export interface Said {
  readonly lines: readonly string[];
  readonly failure?: string;
}

/** How many lines of one list are printed; `--json` writes all. */
const MOST_LISTED = 40;

/** A head with the first lines of what it counts below it. */
export const listed = (head: string, lines: readonly string[]): string[] => [
  head,
  ...lines.slice(0, MOST_LISTED).map((line) => `  ${line}`),
];

/** A run that looked at nothing shows nothing: it fails like one that breaks a claim. */
export function runSaid(run: RunCheck): Said {
  const { places, placesChecked, unseen, probes, reached, checked, byFieldsAlone, skipped, wrong, errors, thrown } =
    run;
  const faults = [
    wrong.length > 0 ? `${wrong.length} claims broken` : undefined,
    errors.length > 0 ? `the check threw at ${errors.length} places` : undefined,
    thrown,
    run.stopped ? "the run was stopped at its time limit" : undefined,
    checked === 0 && !thrown ? "no value of the run could break a claim" : undefined,
  ].filter((fault) => fault !== undefined);
  const head =
    `run: at ${placesChecked} of ${places} places with a claim, a value could break it ` +
    `(${reached} of ${probes} values reached, ${checked} of them telling); ` +
    `${unseen} claims have no value to hold them against; ` +
    `${byFieldsAlone} objects were told by their fields alone` +
    (skipped > 0 ? `; ${skipped} values came after the most that a probe looks at` : "");
  return {
    lines: listed(faults.length > 0 ? `${head}; ${faults.join("; ")}` : head, [...wrong, ...errors]),
    failure: faults.join("; ") || undefined,
  };
}

export function factsSaid({ stated, different, more }: FactsCheck): Said {
  const counted = Object.entries(stated).filter(([, count]) => count > 0);
  const parts = counted.map(([part, count]) => `${count} ${part}${NOT_COMPARED.has(part) ? " (not compared)" : ""}`);
  const head = `today's facts state ${parts.join(", ")}`;
  return {
    lines: listed(`${head}; the answers differ at ${different.length} and say more at ${more.length}`, different),
    failure: different.length > 0 ? `the answers differ from today's facts at ${different.length} places` : undefined,
  };
}

/** The parts of today's facts, and the fields of their statements, that no answer is held against, each with its reason. */
export const NOT_HELD = [
  "of today's facts, no answer is held against these:",
  ...[...NOT_COMPARED].map(([name, reason]) => `  ${name}: ${reason}`),
  "and the answers imply no statement of these, which are only held against them:",
  ...Object.entries(STATED_ALONE).map(([name, reason]) => `  ${name}: ${reason}`),
].join("\n");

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

/** `names`: of the two spellings, the first being the one that the other is held against. */
type Spellings = readonly [first: string, second: string];

/** A place without a pair is no failure, and two spellings without any pair show nothing. */
export function spellingSaid(spelling: Spelling, [first, second]: Spellings): Said {
  const { pairs, unpaired, unreached, different, codeDiffers } = spelling;
  const head =
    `${second} against ${first}: ${pairs} places paired by their text, ` +
    `${unpaired[0].length} of ${first} and ${unpaired[1].length} of ${second} without a pair; ` +
    `${different.length} with another answer, ${unreached} that only one spelling gets to, ` +
    `${codeDiffers} where the finished code proves only one of the two`;
  const failure =
    pairs === 0
      ? `no place of ${second} is paired with one of ${first}`
      : different.length > 0
        ? `${different.length} places of ${second} have another answer than in ${first}`
        : undefined;
  return { lines: listed(head, different), failure };
}

/** The places of each spelling that the other does not have under the same text. */
export const unpairedLines = ({ unpaired }: Spelling, names: Spellings): string[] =>
  names.flatMap((name, at) => listed(`places of ${name} without a pair`, unpaired[at]!));
