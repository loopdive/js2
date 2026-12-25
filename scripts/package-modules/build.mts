// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles the npm packages that the website offers as WebAssembly (#9462) into `website/public/packages`, which is
 * committed: a module, the JavaScript file beside it, and their row in `index.json`. A package is written only when
 * every example gives what the same package gives in Node.
 *
 *   node scripts/npm-corpus/install.mjs
 *   npx tsx scripts/package-modules/build.mts [acorn uuid …]
 */
import { type ChildProcess, execFileSync, fork } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import { compilePreparedBenchmark } from "../../src/benchmarks/prepared-compile.ts";
import { resolvedProgram } from "../lib/resolved-program.mjs";
import { corpusVersion, INSTALL, installProblem } from "../npm-corpus/program.mts";
import { PACKAGES } from "./packages.mjs";
import { loaderSource, type PackageModule, PROGRAM_EXPORTS, programSource } from "./program.mts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const OUT = join(REPO_ROOT, "website/public/packages");
const INDEX = join(OUT, "index.json");
const JOBS = 2;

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

async function build(pkg: PackageModule): Promise<IndexRow> {
  const program = join(INSTALL, `module-${pkg.name}.mjs`);
  writeFileSync(program, programSource(pkg));
  const input = await resolvedProgram(INSTALL, program, PROGRAM_EXPORTS);
  const built = await compilePreparedBenchmark(input, { target: "standalone", prefer: "compact", optimizeLevel: 3 });
  if (!built.ok) throw new Error(`${built.stage}: ${built.error}`);

  const version = corpusVersion(pkg.name);
  const licenses = licensesOf(input.files);
  const wasmPath = join(OUT, `${pkg.name}.wasm`);
  const loaderPath = join(OUT, `${pkg.name}.mjs`);
  writeFileSync(wasmPath, built.binary);
  writeFileSync(loaderPath, loaderSource(pkg, version, licenses.text));

  const compiled = await import(pathToFileURL(loaderPath).href);
  const native = await import(pathToFileURL(program).href);
  const inNode = (name: string, args: readonly unknown[]): unknown => {
    const request = JSON.stringify([name, args]);
    for (let index = 0; index < request.length; index++) native.write(request.charCodeAt(index));
    const length: number = native.call();
    return JSON.parse(Array.from({ length }, (_, index) => String.fromCharCode(native.read(index))).join("")).value;
  };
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

function buildInChild(name: string): Promise<IndexRow> {
  return new Promise((done, fail) => {
    const child: ChildProcess = fork(fileURLToPath(import.meta.url), ["--child", name], {
      execArgv: [...process.execArgv, "--max-old-space-size=4096"],
    });
    child.once("message", (row) => done(row as IndexRow));
    child.once("exit", (code) => fail(new Error(`${name} was not built (exit code ${code})`)));
  });
}

async function main(names: readonly string[]): Promise<void> {
  const problem = installProblem();
  if (problem) throw new Error(`${problem}\nrun: node scripts/npm-corpus/install.mjs`);
  const order = ROWS.map(({ name }) => name);
  const unknown = names.filter((name) => !order.includes(name));
  if (unknown.length > 0) throw new Error(`not in packages.mjs: ${unknown.join(", ")}`);

  const before: IndexRow[] = existsSync(INDEX) ? JSON.parse(readFileSync(INDEX, "utf8")).packages : [];
  const rows = new Map(before.map((row) => [row.name, row]));
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const waiting = [...(names.length > 0 ? names : order)];
  const worker = async (): Promise<void> => {
    for (let name = waiting.shift(); name !== undefined; name = waiting.shift()) {
      try {
        const row = { ...(await buildInChild(name)), built: new Date().toISOString().slice(0, 10), commit };
        rows.set(name, row);
        console.log(`${name}: ${row.bytes} bytes`);
      } catch (error) {
        console.error(String(error));
        process.exitCode = 1;
      }
    }
  };
  await Promise.all(Array.from({ length: JOBS }, worker));
  const packages = order.flatMap((name) => rows.get(name) ?? []);
  writeFileSync(INDEX, `${JSON.stringify({ packages }, null, 2)}\n`);
}

if (process.argv[2] === "--child") {
  const row = await build(ROWS.find(({ name }) => name === process.argv[3])!);
  process.send!(row, () => process.exit(0));
} else {
  await main(process.argv.slice(2));
}
