// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Popular npm packages on the Prepared standalone path: every call of `packages.mjs`, compared with Node.
 *
 *   node scripts/npm-corpus/install.mjs
 *   npx tsx scripts/npm-corpus/run.mts --out .tmp/npm-corpus-run.jsonl
 *     [--packages a,b,c] [--jobs N] [--timeout-s S] [--compare OLD.jsonl [--guard]] [--publish]
 *
 * One JSONL row per package. A second call with the same `--out` measures only what is missing. `--compare` lists the
 * packages that another run compiled and this one does not, the calls it got right and this one does not, and the wrong
 * answers it did not give, and exits with 1 if there is one. `--guard` measures the packages of that run afresh, each
 * within three times the compile time it had there: the merge queue does so with `guard.jsonl`. `--publish` writes the figures of a run over all packages to `benchmarks/results/npm-sample-calls.json`,
 * which the website shows. `.github/workflows/npm-sample-calls.yml` runs it once a day.
 */
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { childLoop, errorText, readRows, runPool } from "../ir-census/pool.mts";
import { refusalOf, trapOf } from "../ir-census/prepared-outcome.mts";
import { loadToolchain, PREPARED_JS_OPTIONS, type Toolchain } from "../ir-census/prepared-toolchain.mts";
import { readThrownValue } from "../lib/wasm-exn-render.mjs";
import { compileInput, corpusFacts, expectedTexts, installProblem, packageNames, writeProgram } from "./program.mts";
import { lostCalls, lostPrograms, newWrongAnswers, publishedPackages, renderSummary, type Row } from "./summary.mts";

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), "../..");
/** What the website shows; the page depends on its format. */
const RESULTS = join(REPO_ROOT, "benchmarks/results/npm-sample-calls.json");

/** How long a guarded package may take: this many times its compile time, and the time around the compile. */
const SLOWDOWN_LIMIT = 3;
const OVERHEAD_MS = 60_000;

const OPTIONS = {
  out: { type: "string" },
  packages: { type: "string" },
  jobs: { type: "string", default: "2" },
  "timeout-s": { type: "string", default: "600" },
  compare: { type: "string" },
  guard: { type: "boolean", default: false },
  publish: { type: "boolean", default: false },
} as const;

type Compiled = Awaited<ReturnType<Toolchain["entry"]["compileMulti"]>>;
type NumberFunction = (value: number) => number;

/** What call `index` gives in an instance of its own: its text, or how it stopped. */
function runCall(tools: Toolchain, compiled: Compiled, index: number): { text: string } | { stopped: string } {
  let instance: WebAssembly.Instance | undefined;
  try {
    instance = tools.runtime.instantiatePreparedArtifact(compiled).instance;
    const { __module_init, prepare, at } = instance.exports as Record<string, NumberFunction>;
    (__module_init as unknown as (() => void) | undefined)?.();
    const length = prepare!(index);
    return { text: String.fromCharCode(...Array.from({ length }, (_, position) => at!(position))) };
  } catch (error) {
    const { abort, trapFrame } = trapOf(tools.entry, compiled, instance, error);
    if (abort) return { stopped: `aborted: ${abort.detail}` };
    return { stopped: trapFrame ? `${errorText(error)} in ${trapFrame}` : readThrownValue(error, { instance }).text };
  }
}

async function measure(tools: Toolchain, name: string): Promise<Row> {
  const { calls, path } = writeProgram(name);
  const expected = expectedTexts(path, calls);
  const input = await compileInput(path);
  const started = performance.now();
  const compiled = await tools.entry.compileMulti(input.files, input.entry, {
    ...PREPARED_JS_OPTIONS,
    // As `js2` compiles a package: code it cannot compile throws an Error where it is reached.
    unsupportedCode: "throw",
    exceptionKindExport: true,
    projectResolutions: input.projectResolutions,
  });
  const compileMs = Math.round(performance.now() - started);
  if (!compiled.success) {
    const { detail = "refused without a detail", line } = refusalOf(tools.entry, compiled);
    const file = compiled.errors.find((error) => error.severity === "error")?.file;
    return {
      file: name,
      compileMs,
      refusal: { detail, file, line },
      calls: calls.map((call) => ({ call, ok: false })),
    };
  }
  const results = calls.map((call, index) => {
    const result = runCall(tools, compiled, index);
    if ("stopped" in result) return { call, ok: false, stopped: result.stopped };
    return result.text === expected[index]
      ? { call, ok: true }
      : { call, ok: false, expected: expected[index], got: result.text };
  });
  return { file: name, compileMs, calls: results };
}

/** Writes the results file of the website, from a run over the whole corpus. */
function publish(rows: readonly Row[]): void {
  if (rows.length !== packageNames().length) throw new Error("--publish needs a row for every package");
  const results = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim(),
    node: process.version,
    compilerPath: "ir",
    packages: publishedPackages(rows, corpusFacts),
  };
  writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
}

/** Says what `after` lost against `before`, the rows of `source`; true if nothing. */
function reportLosses(source: string, before: readonly Row[], after: readonly Row[]): boolean {
  const losses = {
    "packages without a program": lostPrograms(before, after),
    lost: lostCalls(before, after),
    "new wrong answers": newWrongAnswers(before, after),
  };
  for (const [title, lines] of Object.entries(losses))
    console.log(`\n${title} against ${source}: ${lines.length}${lines.map((line) => `\n  ${line}`).join("")}`);
  return Object.values(losses).every((lines) => lines.length === 0);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: OPTIONS });
  if (!values.out) throw new Error("--out is required");
  const problem = installProblem();
  if (problem) throw new Error(`${problem}\nrun: node scripts/npm-corpus/install.mjs`);
  const out = resolve(values.out);
  const before = values.compare === undefined ? undefined : readRows<Row>(resolve(values.compare));
  if (values.guard && !before?.length) throw new Error("--guard needs the rows of --compare");
  const guarded = new Map(values.guard ? before!.map(({ file, compileMs }) => [file, compileMs!]) : []);
  if (values.guard) rmSync(out, { force: true });
  const names = values.packages?.split(",") ?? (values.guard ? [...guarded.keys()] : packageNames());
  const list = `${out}.files.txt`;
  writeFileSync(list, `${names.join("\n")}\n`);
  await runPool({
    files: list,
    out,
    jobs: Number(values.jobs),
    timeoutMs: (name) =>
      guarded.has(name) ? SLOWDOWN_LIMIT * guarded.get(name)! + OVERHEAD_MS : Number(values["timeout-s"]) * 1000,
    child: ["--max-old-space-size=4096", SELF, "--child"],
    cwd: REPO_ROOT,
    recycleAfter: 15,
  });
  const rows = readRows<Row>(out);
  console.log(renderSummary(rows));
  if (values.publish) publish(rows);
  if (before && !reportLosses(values.compare!, before, rows)) process.exitCode = 1;
}

if (process.argv[2] === "--child") {
  const tools = await loadToolchain(REPO_ROOT);
  await childLoop((name) => measure(tools, name));
} else {
  await main();
}
