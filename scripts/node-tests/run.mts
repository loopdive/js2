// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Node's own tests on the Prepared standalone path (#8549), unmodified, at the commit of `pin.json`.
 *
 *   node scripts/node-tests/fetch.mjs
 *   npx tsx scripts/node-tests/run.mts --out .tmp/node-tests/run.jsonl
 *     [--sample N [--seed S] | --files LIST] [--jobs N] [--timeout-s S] [--memory-mb M]
 *
 * One JSONL row per file (`verdict.mts` has the rules), the run's identity in `<out>.run.json` and its figures in
 * `<out>.summary.json`. A second call with the same `--out` measures only the files without a verdict; it refuses rows
 * of another compiler, Node commit or limit (`identity.mts`). LIST has one `<suite>/<file>` per line. Every file gets
 * its own child process.
 *
 * Node's modules are compiled first, once for the run, to `<out>.library`: about ten minutes and 10 GB for all that the
 * tests of a sample ask for.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { childLoop, readRows, retainRows, runPool } from "../ir-census/pool.mts";
import { loadToolchain } from "../ir-census/prepared-toolchain.mts";
import { listedFiles, outOfScopeReason, sampleFiles, testFiles } from "./corpus.mts";
import { CHECKOUT, checkoutProblem, PIN } from "./fetch.mjs";
import { claimOutput, treeIdentity } from "./identity.mts";
import { measureFile } from "./measure.mts";
import { readLibrary, storeLibrary } from "./stored-library.mts";
import { renderSummary, type Row, summarize } from "./summary.mts";
import { isMeasured, lostVerdict } from "./verdict.mts";

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), "../..");

const OPTIONS = {
  out: { type: "string" },
  files: { type: "string" },
  sample: { type: "string" },
  seed: { type: "string", default: "8549" },
  jobs: { type: "string", default: "1" },
  "timeout-s": { type: "string", default: "120" },
  "memory-mb": { type: "string", default: "4096" },
} as const;

/** The value of `--name`, a whole number above zero. */
function count(name: string, value: string): number {
  if (!/^[1-9]\d{0,8}$/.test(value)) throw new Error(`--${name} must be a whole number above zero, got "${value}"`);
  return Number(value);
}

function selectFiles(sample: number | undefined, seed: string, list: string | undefined): string[] {
  const all = testFiles(CHECKOUT, PIN.commit);
  if (sample !== undefined) return sampleFiles(all, sample, seed);
  return list === undefined ? all : listedFiles(readFileSync(resolve(list), "utf8"), all);
}

function recordOutOfScope(files: readonly string[], done: ReadonlySet<string>, out: string): void {
  for (const file of files) {
    const reason = outOfScopeReason(file);
    if (reason && !done.has(file)) appendFileSync(out, `${JSON.stringify({ file, status: "out-of-scope", reason })}\n`);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: OPTIONS });
  if (!values.out) throw new Error("--out is required");
  if (values.files !== undefined && values.sample !== undefined)
    throw new Error("--files and --sample exclude each other");
  const jobs = count("jobs", values.jobs);
  const timeoutS = count("timeout-s", values["timeout-s"]);
  const memoryMb = count("memory-mb", values["memory-mb"]);
  const sample = values.sample === undefined ? undefined : count("sample", values.sample);
  const problem = checkoutProblem(CHECKOUT, PIN.commit);
  if (problem) throw new Error(`${problem}\nrun: node scripts/node-tests/fetch.mjs`);
  const files = selectFiles(sample, values.seed, values.files);
  const out = resolve(values.out);
  const compiler = { ...treeIdentity(REPO_ROOT), node: `${PIN.release} ${PIN.commit}` };
  claimOutput(out, {
    ...compiler,
    engine: process.version,
    totalMemory: totalmem(),
    timeoutS,
    memoryMb,
  });
  recordOutOfScope(files, retainRows<Row>(out, isMeasured), out);
  const list = `${out}.files.txt`;
  writeFileSync(list, `${files.join("\n")}\n`);
  const library = `${out}.library`;
  storeLibrary(library, list, compiler);
  await runPool({
    files: list,
    out,
    jobs,
    timeoutMs: timeoutS * 1000,
    child: [`--max-old-space-size=${memoryMb}`, SELF, "--child", library],
    cwd: REPO_ROOT,
    recycleAfter: 1,
    lostRow: (file, loss) => ({ file, ...lostVerdict(loss) }),
  });
  const summary = summarize(files, readRows<Row>(out));
  writeFileSync(`${out}.summary.json`, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(renderSummary(summary));
}

if (process.argv[2] === "--child") {
  const tools = await loadToolchain(REPO_ROOT);
  const library = readLibrary(process.argv[3]!);
  await childLoop((file, enter) => measureFile(tools, CHECKOUT, file, enter, library));
} else {
  await main();
}
