// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles the npm packages that the website offers as WebAssembly (#9462) into `website/public/packages`, which is
 * committed: a module, the JavaScript file beside it, its performance report, and their row in `index.json`. A package is written only when
 * every example gives what the same package gives in Node.
 *
 *   node scripts/npm-corpus/install.mjs
 *   npx tsx scripts/package-modules/build.mts [acorn uuid …]
 *
 * With `--reports-only` it writes only the performance reports (`<name>.performance.json`, #9476), not the modules.
 */
import { type ChildProcess, execFileSync, fork } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import { compilePreparedBenchmark } from "../../src/benchmarks/prepared-compile.ts";
import { normalizeMultiFileName } from "../../src/checker/multi-file-paths.ts";
import { resolvedProgram } from "../lib/resolved-program.mjs";
import { corpusVersion, INSTALL, installProblem } from "../npm-corpus/program.mts";
import { PACKAGES } from "./packages.mjs";
import { measuredReport } from "./measure.mts";
import { observedTypes } from "./observed-types.mts";
import {
  callModule,
  ENTRY,
  exampleRequests,
  loaderSource,
  type ModuleExports,
  type PackageModule,
  PROGRAM_EXPORTS,
  programSource,
} from "./program.mts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const OUT = join(REPO_ROOT, "website/public/packages");
const INDEX = join(OUT, "index.json");
const JOBS = 2;
const SHOWN_FUNCTIONS = 60;
const REPORTS_ONLY = "--reports-only";

const commit = (): string => execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
const today = (): string => new Date().toISOString().slice(0, 10);

const ROWS = PACKAGES as unknown as readonly PackageModule[];

interface IndexRow {
  readonly name: string;
  readonly [key: string]: unknown;
}

/** Name, version and license text of each package whose files are in the module. */
function licensesOf(files: Readonly<Record<string, string>>): { spdx: string; text: string } {
  const names = new Set<string>();
  for (const file of Object.keys(files)) {
    const name = /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1];
    if (name) names.add(name);
  }
  const licenses = [...names].sort().map((name) => {
    const folder = join(INSTALL, "node_modules", name);
    const { version, license } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    const file = readdirSync(folder).find((entry) => /^licen[cs]e/i.test(entry));
    if (!file) throw new Error(`${name} has no license file`);
    return { license, text: `${name} ${version}\n\n${readFileSync(join(folder, file), "utf8").trim()}` };
  });
  return {
    spdx: [...new Set(licenses.map(({ license }) => license))].join(", "),
    text: licenses.map(({ text }) => text).join("\n\n"),
  };
}

type Outcome = { value: unknown } | { error: string };
function outcomeOf(call: () => unknown): Outcome {
  try {
    return { value: call() };
  } catch (error) {
    return { error: String(error) };
  }
}

async function compile(pkg: PackageModule) {
  const program = join(INSTALL, `module-${pkg.name}.mjs`);
  writeFileSync(program, programSource(pkg));
  const input = await resolvedProgram(INSTALL, program, PROGRAM_EXPORTS);
  const built = await compilePreparedBenchmark(input, {
    target: "standalone",
    prefer: "compact",
    optimizeLevel: 3,
    performanceReport: true,
  });
  if (!built.ok) throw new Error(`${built.stage}: ${built.error}`);
  return { program, input, built };
}

/** Writes what the page shows about the speed of `pkg`. */
async function writeReport(
  pkg: PackageModule,
  { program, input, built }: Awaited<ReturnType<typeof compile>>,
): Promise<void> {
  const wrapper = basename(program);
  // The module that carries the calls and the entry in front of it are no part of the package.
  const operations = built.reported!.operations.filter(({ file }) => file !== wrapper && file !== ENTRY);
  const entry = Object.keys(input.files).find((file) => normalizeMultiFileName(file) === wrapper)!;
  const observed = await observedTypes(input, operations, entry, (exports) => {
    for (const request of exampleRequests(pkg)) callModule(exports as ModuleExports, request);
  });
  const report = await measuredReport(pkg, built.reported!, wrapper);
  const functions = report.functions.slice(0, SHOWN_FUNCTIONS).map(({ wasmFunctions: _, ...shown }) => shown);
  const shown = {
    version: corpusVersion(pkg.name),
    built: today(),
    commit: commit(),
    ...report,
    ...observed,
    functions,
  };
  writeFileSync(join(OUT, `${pkg.name}.performance.json`), `${JSON.stringify(shown)}\n`);
}

async function build(pkg: PackageModule): Promise<IndexRow> {
  const compiledPackage = await compile(pkg);
  const { program, input, built } = compiledPackage;

  const version = corpusVersion(pkg.name);
  const licenses = licensesOf(input.files);
  const wasmPath = join(OUT, `${pkg.name}.wasm`);
  const loaderPath = join(OUT, `${pkg.name}.mjs`);
  writeFileSync(wasmPath, built.binary);
  writeFileSync(loaderPath, loaderSource(pkg, version, licenses.text));

  const compiled = await import(pathToFileURL(loaderPath).href);
  const native = await import(pathToFileURL(program).href);
  const inNode = (name: string, args: readonly unknown[]): unknown =>
    JSON.parse(callModule(native, JSON.stringify([name, args]))).value;
  const functions = Object.entries(pkg.functions).map(([name, { parameters, example, host }]) => {
    const outcome = outcomeOf(() => compiled[name](...example));
    if ("error" in outcome) throw new Error(`${name}: ${outcome.error}`);
    // What the host adds differs from call to call.
    if (host) return { name, parameters, example };
    const expected = inNode(name, example);
    if (JSON.stringify(outcome.value) !== JSON.stringify(expected))
      throw new Error(`${name}: ${JSON.stringify(outcome.value)} instead of ${JSON.stringify(expected)}`);
    return { name, parameters, example, result: expected };
  });
  await writeReport(pkg, compiledPackage);
  return {
    name: pkg.name,
    version,
    about: pkg.about,
    license: licenses.spdx,
    bytes: built.binary.length,
    gzipBytes: gzipSync(built.binary, { level: 9 }).length,
    functions,
  };
}

/** The new row of the package, or none where only its report was asked for. */
function buildInChild(name: string, mode: string): Promise<IndexRow | undefined> {
  return new Promise((done, fail) => {
    const child: ChildProcess = fork(fileURLToPath(import.meta.url), [mode, name], {
      execArgv: [...process.execArgv, "--max-old-space-size=4096"],
    });
    child.once("message", (row) => done((row as IndexRow | null) ?? undefined));
    child.once("exit", (code) => fail(new Error(`${name} was not built (exit code ${code})`)));
  });
}

async function main(args: readonly string[]): Promise<void> {
  const reportsOnly = args.includes(REPORTS_ONLY);
  const names = args.filter((arg) => arg !== REPORTS_ONLY);
  const problem = installProblem();
  if (problem) throw new Error(`${problem}\nrun: node scripts/npm-corpus/install.mjs`);
  const order = ROWS.map(({ name }) => name);
  const unknown = names.filter((name) => !order.includes(name));
  if (unknown.length > 0) throw new Error(`not in packages.mjs: ${unknown.join(", ")}`);

  const before: IndexRow[] = existsSync(INDEX) ? JSON.parse(readFileSync(INDEX, "utf8")).packages : [];
  const rows = new Map(before.map((row) => [row.name, row]));
  const waiting = [...(names.length > 0 ? names : order)];
  const worker = async (): Promise<void> => {
    for (let name = waiting.shift(); name !== undefined; name = waiting.shift()) {
      try {
        const built = await buildInChild(name, reportsOnly ? "--child-report" : "--child");
        if (!built) {
          console.log(`${name}: report written`);
          continue;
        }
        const row = { ...built, built: today(), commit: commit() };
        rows.set(name, row);
        console.log(`${name}: ${row.bytes} bytes`);
      } catch (error) {
        console.error(String(error));
        process.exitCode = 1;
      }
    }
  };
  await Promise.all(Array.from({ length: JOBS }, worker));
  if (reportsOnly) return;
  const packages = order.flatMap((name) => rows.get(name) ?? []);
  writeFileSync(INDEX, `${JSON.stringify({ packages }, null, 2)}\n`);
}

const [mode, only] = process.argv.slice(2);
if (mode === "--child" || mode === "--child-report") {
  const pkg = ROWS.find(({ name }) => name === only)!;
  const row = mode === "--child" ? await build(pkg) : await writeReport(pkg, await compile(pkg));
  process.send!(row ?? null, () => process.exit(0));
} else {
  await main(process.argv.slice(2));
}
