// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Compares, for each operation of a program that needs a type, what the finished code of a compile proves with
// what the analysis of the same compile knows, asked through the four answers of `lib/value-census/answers.mts`.
//
// Usage: pnpm run census:values -- <program>... [--why] [--run] [--most <n>] [--seconds <n>] [--times] [--spellings]
//                                  [--json <file>] [--flags <flags of the command line>]
//
// A program is one of the speed guard (`acorn-wasmgc`), a benchmark of Octane by its name, or a file. A file goes
// through the command line of the compiler, with the flags that the website compiles its bundles with unless `--flags`
// gives others. Each program is compiled in a process of its own, by the same code as outside this tool
// (`lib/value-census/front-door.mts`).
//
// Every program is asked whether the facts that the compiler lowers with are these answers
// (`lib/value-census/todays-facts.mts`), and whether the census counts the finished code as the compiler's own report
// does. `--run` also runs the program in Node and compares the answers with the values of the run
// (`lib/value-census/run-check.mts`), at most `--most` values at each place and for at most `--seconds`. `--times`
// adds where each compile spent its time (`lib/value-census/time-command.mts`). `--spellings` takes the programs as
// spellings of the first one and lists the places with another answer (`lib/value-census/spellings.mts`). `--why`
// lists the reasons behind the differences of the table, the places of a spelling that the other does not have, and
// what of today's facts no answer is held against. `--json` writes all of it to a file.
//
// The status is 1 where a program does not compile or gets no analysis of its objects, where the census itself fails,
// where a run breaks a claim, throws, is stopped, makes the check throw or looks at no value that could break a claim,
// where the answers differ from today's facts, where the census and the report count differently, and where a spelling
// has another answer or no place in common with the first. It is 2 for arguments that the command does not take.
import { writeFileSync } from "node:fs";
import type { CensusRow } from "./lib/value-census/census.mts";
import {
  factsSaid,
  listed,
  NOT_HELD,
  reportSaid,
  runSaid,
  spellingSaid,
  unpairedLines,
} from "./lib/value-census/checks.mts";
import { type Compiled, compileThrough, type DoorOptions } from "./lib/value-census/front-door.mts";
import { Misuse, type Options, optionsOf, USAGE } from "./lib/value-census/options.mts";
import { sameAnswers, type Spelling } from "./lib/value-census/spellings.mts";
import { DIFFERENCES, reasonsOf, type Sums, sumsOf, tableOf } from "./lib/value-census/table.mts";
import { timesLine } from "./lib/value-census/times.mts";

/** One program: what its compile left, what its checks say, and why the command fails with it. */
interface Checked {
  readonly compiled?: Compiled;
  readonly rows: readonly CensusRow[];
  readonly lines: readonly string[];
  readonly failures: readonly string[];
}

function check(program: string, door: DoorOptions): Checked {
  let compiled: Compiled;
  try {
    compiled = compileThrough(program, door);
  } catch (error) {
    return { rows: [], lines: [], failures: [String(error)] };
  }
  const { census, times } = compiled.observed;
  if (!census) return { compiled, rows: [], lines: [], failures: ["the compile ran no analysis of its objects"] };
  const { rows, facts, run } = census;
  const said = [reportSaid(rows, compiled.reported), factsSaid(facts), ...(run ? [runSaid(run)] : [])];
  return {
    compiled,
    rows,
    lines: [...said.flatMap((each) => each.lines), ...(times ? [timesLine(times)] : [])],
    failures: said.flatMap(({ failure }) => failure ?? []),
  };
}

/** One line of the table for each file of a program's own; a program of one file is named as it was given. */
function sumsByFile(program: string, rows: readonly CensusRow[]): (readonly [string, Sums])[] {
  const files = [...new Set(rows.map(({ file }) => file))];
  return files.map((file) => [
    files.length === 1 ? program : `${program}: ${file}`,
    sumsOf(rows.filter((row) => row.file === file)),
  ]);
}

/** Every other program against the first, where both have a census. */
function spellingsOf(checked: ReadonlyMap<string, Checked>): Map<string, Spelling> {
  const [[, first], ...others] = [...checked] as [[string, Checked], ...[string, Checked][]];
  const paired = others.filter(([, { rows }]) => first.rows.length > 0 && rows.length > 0);
  return new Map(paired.map(([program, { rows }]) => [program, sameAnswers(first.rows, rows)]));
}

function main({ programs, door, why, spellings, json }: Options): void {
  const checked = new Map(programs.map((program) => [program, check(program, door)]));
  const failures = [...checked].flatMap(([program, each]) => each.failures.map((failure) => `${program}: ${failure}`));
  console.log(tableOf(new Map([...checked].flatMap(([program, { rows }]) => sumsByFile(program, rows)))));
  for (const [program, { lines }] of checked)
    if (lines.length > 0) console.log(`\n${listed(program, lines).join("\n")}`);
  const spellingOf = spellings ? spellingsOf(checked) : new Map<string, Spelling>();
  for (const [program, spelling] of spellingOf) {
    const names = [programs[0]!, program] as const;
    const { lines, failure } = spellingSaid(spelling, names);
    console.log(`\n${[...lines, ...(why ? unpairedLines(spelling, names) : [])].join("\n")}`);
    if (failure) failures.push(failure);
  }
  const rows = [...checked.values()].flatMap((each) => each.rows);
  if (why) for (const [title, pick] of Object.entries(DIFFERENCES)) console.log(`\n${title}\n${reasonsOf(rows, pick)}`);
  if (why) console.log(`\n${NOT_HELD}`);
  const written = [...checked].map(([program, { compiled }]) => [
    program,
    { ...compiled, spelling: spellingOf.get(program) },
  ]);
  if (json) writeFileSync(json, JSON.stringify(Object.fromEntries(written)));
  if (failures.length > 0) console.error(`\n${failures.join("\n")}`);
  process.exitCode = failures.length > 0 ? 1 : 0;
}

try {
  const options = optionsOf(process.argv.slice(2));
  if (options) main(options);
  else console.log(USAGE);
} catch (error) {
  if (!(error instanceof Misuse)) throw error;
  console.error(`${error.message}\n${USAGE}`);
  process.exitCode = 2;
}
