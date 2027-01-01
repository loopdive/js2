// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Compares, for each operation of a program that needs a type, what the finished code of a compile proves with
// what the analysis of the same compile knows, asked through the four answers of `lib/value-census/answers.mts`.
//
// Usage: pnpm run census:values -- <program>... [--why] [--run] [--most <n>] [--times] [--spellings] [--json <file>]
//                                  [--flags <flags of the command line>]
//
// A program is one of the speed guard (`acorn-wasmgc`), a benchmark of Octane by its name, or a file. A file goes
// through the command line of the compiler, with the flags that the website compiles its bundles with unless `--flags`
// gives others. Each program is compiled in a process of its own, by the same code as outside this tool
// (`lib/value-census/front-door.mts`).
//
// Every program is asked whether the facts that the compiler lowers with are these answers
// (`lib/value-census/todays-facts.mts`), and whether the census counts the finished code as the compiler's own report
// does. `--run` also runs the program in Node and compares the answers with the values of the run
// (`lib/value-census/run-check.mts`), at most `--most` values at each place. `--times` adds where each compile spent
// its time (`lib/value-census/times.mts`). `--spellings` takes the programs as spellings of the first one and lists the
// places with another answer (`lib/value-census/spellings.mts`). `--why` lists the reasons behind the differences of
// the table. `--json` writes all of it to a file.
//
// The status is 1 where a program does not compile or gets no analysis of its objects, where a run breaks a claim,
// throws, is stopped or makes the check throw, where the answers differ from today's facts, and where the census and
// the report count differently. It is 2 for arguments that the command does not know.
import { writeFileSync } from "node:fs";
import type { CensusRow } from "./lib/value-census/census.mts";
import { factsSaid, listed, reportSaid, runSaid, timesLine } from "./lib/value-census/checks.mts";
import { type Compiled, compileThrough } from "./lib/value-census/front-door.mts";
import { sameAnswers, type Spelling } from "./lib/value-census/spellings.mts";
import { DIFFERENCES, reasonsOf, type Sums, sumsOf, tableOf } from "./lib/value-census/table.mts";

const USAGE =
  "usage: pnpm run census:values -- <program>... [--why] [--run] [--most <n>] [--times] [--spellings] [--json <file>] [--flags <flags of the command line>]";
const SITE_FLAGS = ["--target", "wasi", "-O", "--ir", "--skip-semantic-diagnostics"];
const SWITCHES = ["--why", "--run", "--times", "--spellings"];
const VALUED = ["--most", "--json"];

function misused(why: string): never {
  console.error(`${why}\n${USAGE}`);
  process.exit(2);
}

function options(args: readonly string[]) {
  const flagsAt = args.indexOf("--flags");
  const own = flagsAt < 0 ? args : args.slice(0, flagsAt);
  const programs: string[] = [];
  const given = new Map<string, string>();
  for (let at = 0; at < own.length; at++) {
    const arg = own[at]!;
    if (!arg.startsWith("--")) programs.push(arg);
    else if (SWITCHES.includes(arg)) given.set(arg, "");
    else if (VALUED.includes(arg) && at + 1 < own.length) given.set(arg, own[++at]!);
    else misused(`${arg}: not known, or without its value`);
  }
  const most = given.has("--most") ? Number(given.get("--most")) : undefined;
  if (most !== undefined && !(Number.isInteger(most) && most > 0)) misused("--most takes a count of values");
  if (most !== undefined && !given.has("--run")) misused("--most is for --run");
  if (programs.length < (given.has("--spellings") ? 2 : 1)) misused("too few programs");
  return {
    programs,
    door: {
      flags: flagsAt < 0 ? SITE_FLAGS : args.slice(flagsAt + 1),
      run: given.has("--run") ? { most } : undefined,
      times: given.has("--times"),
    },
    why: given.has("--why"),
    spellings: given.has("--spellings"),
    json: given.get("--json"),
  };
}

const fileOf = ({ place }: CensusRow): string => place.slice(0, place.indexOf(":"));

/** One line of the table for each file of a program's own; a program of one file is named as it was given. */
function sumsByFile(program: string, rows: readonly CensusRow[]): (readonly [string, Sums])[] {
  const files = [...new Set(rows.map(fileOf))];
  return files.map((file) => [
    files.length === 1 ? program : `${program}: ${file}`,
    sumsOf(rows.filter((row) => fileOf(row) === file)),
  ]);
}

const { programs, door, why, spellings, json } = options(process.argv.slice(2));
const sums = new Map<string, Sums>();
const compiledOf = new Map<string, Compiled>();
const rowsOf = new Map<string, readonly CensusRow[]>();
const checks: string[] = [];
const failures: string[] = [];
for (const program of programs) {
  let compiled: Compiled;
  try {
    compiled = compileThrough(program, door);
  } catch (error) {
    failures.push(`${program}: ${String(error)}`);
    continue;
  }
  compiledOf.set(program, compiled);
  const { census, times } = compiled.observed;
  if (!census) {
    failures.push(`${program}: the compile ran no analysis of its objects`);
    continue;
  }
  const { rows, facts, run } = census;
  const said = [reportSaid(rows, compiled.reported), factsSaid(facts), ...(run ? [runSaid(run)] : [])];
  const lines = [...said.flatMap((each) => each.lines), ...(times ? [timesLine(times)] : [])];
  checks.push(program, ...lines.map((line) => `  ${line}`));
  failures.push(...said.flatMap(({ failure }) => (failure ? [`${program}: ${failure}`] : [])));
  for (const [name, each] of sumsByFile(program, rows)) sums.set(name, each);
  rowsOf.set(program, rows);
}

console.log(tableOf(sums));
if (checks.length > 0) console.log(`\n${checks.join("\n")}`);
const reference = programs[0]!;
const first = spellings ? rowsOf.get(reference) : undefined;
const spellingOf = new Map<string, Spelling>();
if (first)
  for (const [program, rows] of rowsOf) if (program !== reference) spellingOf.set(program, sameAnswers(first, rows));
for (const [program, { pairs, unpaired, different, codeDiffers }] of spellingOf) {
  const head = `${program} against ${reference}: ${pairs} places paired by their text, ${unpaired} without a pair`;
  const differs = `${different.length} with another answer, ${codeDiffers} where the finished code proves only one of the two`;
  console.log(`\n${listed(`${head}; ${differs}`, different).join("\n")}`);
}
if (why)
  for (const [title, pick] of Object.entries(DIFFERENCES))
    console.log(`\n${title}\n${reasonsOf([...rowsOf.values()].flat(), pick)}`);
if (json) {
  const written = [...compiledOf].map(([program, compiled]) => [
    program,
    { ...compiled, spelling: spellingOf.get(program) },
  ]);
  writeFileSync(json, JSON.stringify(Object.fromEntries(written)));
}
if (failures.length > 0) {
  console.error(`\n${failures.join("\n")}`);
  process.exitCode = 1;
}
