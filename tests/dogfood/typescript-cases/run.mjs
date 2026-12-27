// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10211) TypeScript's own compiler test cases with the compiler that js2 made of TypeScript: errors, output, types and
 * symbols of each case against the files of the release. A run that the same program gets wrong in Node is not counted.
 *
 *   node --max-old-space-size=12288 --stack-size=4000 --import tsx tests/dogfood/typescript-cases/run.mjs [--step N]
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { compilePreparedBenchmark, typedEntryProgram } from "../../../src/benchmarks/prepared-compile.ts";
import { setupNpmCompatCatalogPackage } from "../npm-compat-catalog.mjs";
import { PACKAGE_ENTRY_LIMITS } from "../package-entry-harness.mjs";
import { setupTypescriptUpstreamSuite } from "../setup-typescript-upstream-suite.mjs";
import { CASE_EXPORTS, casesProgram } from "./program.mjs";

const OUT = fileURLToPath(new URL("../../../.tmp/typescript-cases/", import.meta.url));
const PART = fileURLToPath(new URL("part.mjs", import.meta.url));
/** Each holds TypeScript, its library files and a case: up to 3 GB. */
const PROCESSES = 3;
/** One compile, then about 30 minutes of cases for one processor. */
const BUDGET_MS = 90 * 60_000;

function runPart(program, out, settings) {
  const child = spawn(process.execPath, ["--stack-size=4000", "--import", "tsx", PART, program, out, ...settings], {
    stdio: "inherit",
  });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, signal) => (code === 0 ? resolve() : reject(new Error(`${program}: ${signal ?? code}`))));
  });
}

/** The runs of every `step`th case: by name, what differs from the release. */
async function results(program, lane, step, { entry, root }) {
  const outs = Array.from({ length: PROCESSES }, (_, index) => join(OUT, `${lane}-${index}.jsonl`));
  await Promise.all(
    outs.map((out, index) => runPart(program, out, [entry, root, String(step * PROCESSES), String(step * index)])),
  );
  const rows = outs.flatMap((out) =>
    readFileSync(out, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((row) => JSON.parse(row)),
  );
  return new Map(rows.map(({ id, differs }) => [id, differs]));
}

/** Compiles the program and runs every `step`th case in Node and in Wasm. */
export async function runTypescriptCases({ step = 1 } = {}) {
  const release = {
    entry: setupNpmCompatCatalogPackage("typescript").entryModulePath,
    root: setupTypescriptUpstreamSuite().root,
  };
  mkdirSync(OUT, { recursive: true });
  const source = casesProgram(release.entry, release.root);
  const script = join(OUT, "program.mjs");
  writeFileSync(script, source);
  const inNode = await results(script, "node", step, release);

  const build = await compilePreparedBenchmark(typedEntryProgram(source, CASE_EXPORTS), {
    target: "standalone",
    unsupportedCode: "throw",
  });
  const counted = [...inNode].filter(([, differs]) => differs.length === 0).map(([id]) => id);
  const report = { runs: inNode.size, total: counted.length, nativeFailed: inNode.size - counted.length };
  if (!build.ok) return { ...report, passed: 0, failures: [], error: `${build.stage}: ${build.error}` };
  const binary = join(OUT, "program.wasm");
  writeFileSync(binary, build.binary);
  const inWasm = await results(binary, "wasm", step, release);
  const failures = counted.filter((id) => inWasm.get(id)?.length !== 0).map((id) => ({ id, differs: inWasm.get(id) }));
  return { ...report, passed: counted.length - failures.length, failures };
}

/** The row of the npm page. The compile needs a larger heap and stack than the caller's process has. */
export function typescriptCasesRow() {
  const child = spawnSync(
    process.execPath,
    [...PACKAGE_ENTRY_LIMITS.nodeArgs, "--import", "tsx", fileURLToPath(import.meta.url)],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"], timeout: BUDGET_MS },
  );
  if (child.error?.code === "ETIMEDOUT")
    return { status: "blocked", reason: `the compiler cases exceeded the ${BUDGET_MS}ms budget` };
  if (!child.stdout) return { status: "blocked", reason: `the runner ended with ${child.signal ?? child.status}` };
  const { error, failures, ...counts } = JSON.parse(child.stdout);
  return error ? { status: "blocked", reason: error } : { ...counts, failures: failures.slice(0, 20) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { step: { type: "string", default: "1" } } });
  const report = await runTypescriptCases({ step: Number(values.step) });
  console.log(JSON.stringify(report, undefined, 2));
  if (report.passed !== report.total) process.exitCode = 1;
}
