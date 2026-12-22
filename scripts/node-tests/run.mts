// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Node's own tests on the Prepared standalone path (#8549), unmodified, at the commit of `pin.json`.
 *
 *   node scripts/node-tests/fetch.mjs
 *   npx tsx scripts/node-tests/run.mts --out .tmp/node-tests/run.jsonl
 *     [--sample N [--seed S] | --files LIST] [--jobs N] [--timeout-s S] [--memory-mb M]
 *
 * One JSONL row per file (`verdict.mts` has the rules), the run's identity in `<out>.run.json` and its figures in
 * `<out>.summary.json`. A second call with the same `--out` measures only the files without a row; it refuses rows of
 * another compiler or Node commit. LIST has one `<suite>/<file>` per line. Every file gets its own child process.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { childLoop, doneFiles, errorText, runPool } from "../ir-census/pool.mts";
import { refusalOf, trapOf } from "../ir-census/prepared-outcome.mts";
import { type Entry, loadToolchain, PREPARED_JS_OPTIONS, type Toolchain } from "../ir-census/prepared-toolchain.mts";
import { renderHarnessThrownText } from "../lib/wasm-exn-render.mjs";
import { drainAndCaptureNativeStdout } from "../test262-native-drain.mjs";
import { outOfScopeReason, sampleFiles, testFiles } from "./corpus.mts";
import { CHECKOUT, checkoutProblem, git, PIN } from "./fetch.mjs";
import { loadTestGraph, type TestGraph } from "./graph.mts";
import { renderSummary, type Row, summarize } from "./summary.mts";
import { lostVerdict, verdictOf } from "./verdict.mts";

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), "../..");

type CompileResult = Awaited<ReturnType<Entry["compileMulti"]>>;

interface Refusal {
  readonly refusal: string;
  /** The file of the program the compiler stopped in, where it names one. */
  readonly refusedIn?: string;
}

/** The compile of `test`: its result, or why there is none. */
async function compileTest(tools: Toolchain, test: TestGraph): Promise<CompileResult | Refusal> {
  let result: CompileResult;
  try {
    result = await tools.entry.compileMulti(test.graph.files, test.entryKey, {
      ...PREPARED_JS_OPTIONS,
      projectResolutions: test.graph.projectResolutions,
    });
  } catch (error) {
    return { refusal: `compiler crash: ${errorText(error)}` };
  }
  if (tools.entry.requiredPreparedEmission(result) && result.success) return result;
  return {
    refusal: refusalOf(tools.entry, result).detail ?? "refused without a detail",
    refusedIn: result.errors.find((error) => error.severity === "error")?.file,
  };
}

/** What the program threw or trapped with, or undefined when it and its microtasks returned. */
function runTest(tools: Toolchain, result: CompileResult): string | undefined {
  let instance: WebAssembly.Instance | undefined;
  try {
    instance = tools.runtime.instantiatePreparedArtifact(result).instance;
    (instance.exports.__module_init as (() => void) | undefined)?.();
    const drainError = drainAndCaptureNativeStdout(instance.exports, [], () => {});
    if (drainError) throw drainError;
    return undefined;
  } catch (error) {
    const { abort } = trapOf(tools.entry, result, instance, error);
    return abort ? `aborted: ${abort.detail}` : renderHarnessThrownText(error, instance);
  }
}

async function measureFile(tools: Toolchain, file: string): Promise<object> {
  const path = join(CHECKOUT, "test", file);
  const flags = /\/\/ Flags:\s+(--.*)/.exec(readFileSync(path, "utf8"))?.[1]?.trim();
  const started = performance.now();
  const test = loadTestGraph(path, CHECKOUT);
  const compiled = await compileTest(tools, test);
  const compileMs = Math.round(performance.now() - started);
  const { missingModules, conditionalModules, unverified } = test;
  const refused = "refusal" in compiled ? compiled : undefined;
  const complete = missingModules.length + conditionalModules.length === 0;
  const thrown = "refusal" in compiled || !complete ? undefined : runTest(tools, compiled);
  return {
    file,
    ...verdictOf({ missingModules, conditionalModules, refusal: refused?.refusal, thrown, unverified }),
    missingModules,
    conditionalModules,
    ...refused,
    unverified,
    flags,
    compileMs,
  };
}

/** Records which compiler and Node commit the rows of `out` belong to, or throws when it has rows of another run. */
function claimOutput(out: string): void {
  const identity = {
    compiler: git(REPO_ROOT, "rev-parse", "HEAD"),
    compilerModified: git(REPO_ROOT, "status", "--porcelain", "--", "src") !== "",
    node: `${PIN.release} ${PIN.commit}`,
  };
  const path = `${out}.run.json`;
  if (existsSync(path)) {
    const { started: _started, ...previous } = JSON.parse(readFileSync(path, "utf8"));
    if (JSON.stringify(previous) !== JSON.stringify(identity))
      throw new Error(`${out} has rows of another run: ${JSON.stringify(previous)}`);
    return;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ ...identity, started: new Date().toISOString() }, null, 2)}\n`);
}

function selectFiles(values: { files?: string; sample?: string; seed: string }): string[] {
  const all = testFiles(CHECKOUT);
  if (values.sample) return sampleFiles(all, Number(values.sample), values.seed);
  if (!values.files) return all;
  const listed = readFileSync(resolve(values.files), "utf8").split("\n").filter(Boolean);
  const unknown = listed.filter((file) => !all.includes(file));
  if (unknown.length > 0) throw new Error(`not a Node test: ${unknown.join(", ")}`);
  return listed;
}

function recordOutOfScope(files: readonly string[], out: string): void {
  const done = doneFiles(out);
  for (const file of files) {
    const reason = outOfScopeReason(file);
    if (reason && !done.has(file)) appendFileSync(out, `${JSON.stringify({ file, status: "out-of-scope", reason })}\n`);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      files: { type: "string" },
      sample: { type: "string" },
      seed: { type: "string", default: "8549" },
      jobs: { type: "string", default: "1" },
      "timeout-s": { type: "string", default: "120" },
      "memory-mb": { type: "string", default: "4096" },
    },
  });
  if (!values.out) throw new Error("--out is required");
  const problem = checkoutProblem(CHECKOUT, PIN.commit);
  if (problem) throw new Error(`${problem}\nrun: node scripts/node-tests/fetch.mjs`);
  const out = resolve(values.out);
  claimOutput(out);
  const files = selectFiles(values);
  recordOutOfScope(files, out);
  const list = `${out}.files.txt`;
  writeFileSync(list, `${files.join("\n")}\n`);
  await runPool({
    files: list,
    out,
    jobs: Number(values.jobs),
    timeoutMs: Number(values["timeout-s"]) * 1000,
    child: [`--max-old-space-size=${values["memory-mb"]}`, SELF, "--child"],
    cwd: REPO_ROOT,
    recycleAfter: 1,
    lostRow: (file, loss) => ({ file, ...lostVerdict(loss) }),
  });
  const rows = readFileSync(out, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Row);
  const summary = summarize(files, rows);
  writeFileSync(`${out}.summary.json`, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(renderSummary(summary));
}

if (process.argv[2] === "--child") {
  const tools = await loadToolchain(REPO_ROOT);
  await childLoop((file) => measureFile(tools, file));
} else {
  await main();
}
