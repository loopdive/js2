// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Compares, for each operation of a program that needs a type, what the finished code of a compile proves with
// what the analysis of the same compile knows, asked through the four answers of `lib/value-census/answers.mts`.
//
// Usage: pnpm run census:values -- <program>... [--why] [--run] [--times] [--rows <directory>] [--flags <flags of the command line>]
//
// A program is one of the speed guard (`acorn-wasmgc`), a benchmark of Octane by its name, or a file. A file goes
// through the command line of the compiler, with the flags that the website compiles its bundles with unless others
// are given. Each program is compiled in a process of its own, by the same code as outside this tool. `--run` also
// runs each program in Node and compares what the answers claim with the values of the run (`lib/value-census/run-check.mts`).
// Each program is also asked whether the facts that the compiler lowers with are these answers (`lib/value-census/todays-facts.mts`).
// `--times` adds where each compile spent its time (`lib/value-census/times.mts`).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CensusRow } from "./lib/value-census/census.mts";
import { type CheckedCensus, type Observed, OUT, RUN, TIMES } from "./lib/value-census/hook.mts";
import type { Times } from "./lib/value-census/times.mts";
import { DIFFERENCES, reasonsOf, type Sums, sumsOf, tableOf } from "./lib/value-census/table.mts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const HOOK = join(HERE, "lib/value-census/hook.mts");
const BENCHMARK_DOOR = join(HERE, "lib/value-census/benchmark-door.mts");
const COMMAND_LINE = join(HERE, "../src/cli.ts");
/** What a compile of the largest programs needs. */
const MEMORY = "--max-old-space-size=8192";
/** How many broken claims or differences of a program are printed; `--rows` writes all. */
const MOST_LISTED = 40;
const SITE_FLAGS = ["--target", "wasi", "-O", "--ir", "--skip-semantic-diagnostics"];
/** What runs a benchmark of the harness once it is loaded. A bundle runs when it is loaded. */
const HARNESS_DRIVE = "octane_run(1);octane_teardown();";

interface Asked {
  readonly flags: readonly string[];
  readonly runs: boolean;
  readonly times: boolean;
}

/** What the program's own front door compiles: usually one program. */
function observe(program: string, { flags, runs, times }: Asked, scratch: string): Observed {
  const out = join(scratch, `${basename(program)}.json`);
  const isFile = existsSync(program);
  const command = isFile ? [COMMAND_LINE, resolve(program), ...flags, "-o", `${out}.wasm`] : [BENCHMARK_DOOR, program];
  const drive = runs ? { [RUN]: isFile ? "" : HARNESS_DRIVE } : {};
  const timed = times ? { [TIMES]: "" } : {};
  const { status, stderr } = spawnSync(process.execPath, [MEMORY, "--import", "tsx", "--import", HOOK, ...command], {
    env: { ...process.env, [OUT]: out, ...drive, ...timed },
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  if (status !== 0 || !existsSync(out)) throw new Error(`${program}: the compile failed\n${stderr.slice(-2000)}`);
  return JSON.parse(readFileSync(out, "utf8")) as Observed;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const share = (part: number, all: number): string => `${seconds(part)} (${Math.round((100 * part) / all)} %)`;

const timesLine = (program: string, { all, compiler, collector, flow, facts }: Times): string =>
  `${basename(program)}: the compiler ran ${seconds(compiler)} of the command's ${seconds(all)} (collector ${seconds(collector)}); ` +
  `of the compiler's time, the flow ${share(flow, compiler)}, the facts and their use ${share(facts, compiler)}`;

/** What the run of a program says of the answers, with the first of the claims that it breaks. */
function runLines(program: string, { run }: CheckedCensus): readonly string[] {
  if (!run) return [];
  const { probes, reached, wrong, thrown } = run;
  const head = `${basename(program)}: ${reached} of ${probes} values with a claim were reached, ${wrong.length} claims broken`;
  return [thrown ? `${head}; ${thrown}` : head, ...wrong.slice(0, MOST_LISTED).map((line) => `  ${line}`)];
}

/** Whether today's facts are the answers, with the first places where the answers do not say what the facts do. */
function factsLines(program: string, { facts }: CheckedCensus): readonly string[] {
  if (!facts) return [];
  const { stated, different, more } = facts;
  const head = `${basename(program)}: today's facts state ${stated} accesses, calls and new`;
  const sums = `the answers differ at ${different.length} and say more at ${more.length}`;
  return [`${head}, ${sums}`, ...different.slice(0, MOST_LISTED).map((line) => `  ${line}`)];
}

const fileOf = ({ place }: CensusRow): string => place.slice(0, place.indexOf(":"));

function options(args: readonly string[]) {
  const flagsAt = args.indexOf("--flags");
  const own = flagsAt < 0 ? args : args.slice(0, flagsAt);
  // The directory that follows `--rows` is no program.
  const rowsAt = own.includes("--rows") ? own.indexOf("--rows") + 1 : undefined;
  return {
    programs: own.filter((arg, index) => !arg.startsWith("--") && index !== rowsAt),
    flags: flagsAt < 0 ? SITE_FLAGS : args.slice(flagsAt + 1),
    rows: rowsAt === undefined ? undefined : own[rowsAt],
    why: own.includes("--why"),
    runs: own.includes("--run"),
    times: own.includes("--times"),
  };
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  const { programs, rows: rowsTo, why, ...asked } = options(process.argv.slice(2));
  if (programs.length === 0)
    throw new Error("usage: pnpm run census:values -- <program>... [--why] [--run] [--times] [--rows <directory>]");
  const scratch = mkdtempSync(join(tmpdir(), "value-census-"));
  if (rowsTo) mkdirSync(rowsTo, { recursive: true });
  const sums = new Map<string, Sums>();
  const all: CensusRow[] = [];
  const checks: string[] = [];
  for (const program of programs) {
    const { compiles, times } = observe(program, asked, scratch);
    // The last compile is the program itself: one before it is a library that it was built on.
    const census = compiles.at(-1);
    const { rows } = census ?? {};
    if (!census || !rows) {
      console.error(`${program}: the compile ran no analysis of its objects`);
      continue;
    }
    checks.push(...runLines(program, census), ...factsLines(program, census));
    if (times) checks.push(timesLine(program, times));
    for (const file of new Set(rows.map(fileOf)))
      sums.set(
        file === basename(program) ? file : `${basename(program)}: ${file}`,
        sumsOf(rows.filter((row) => fileOf(row) === file)),
      );
    all.push(...rows);
    if (rowsTo) writeFileSync(join(rowsTo, `${basename(program)}.rows.json`), JSON.stringify(rows));
    for (const check of ["run", "facts"] as const)
      if (rowsTo && census[check])
        writeFileSync(join(rowsTo, `${basename(program)}.${check}.json`), JSON.stringify(census[check]));
  }
  console.log(tableOf(sums));
  if (checks.length > 0) console.log(`\n${checks.join("\n")}`);
  if (why) for (const [title, pick] of Object.entries(DIFFERENCES)) console.log(`\n${title}\n${reasonsOf(all, pick)}`);
}
