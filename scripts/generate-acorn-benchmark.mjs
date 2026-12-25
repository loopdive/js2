#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9235) Acorn, a real parser as published on npm: plain JavaScript in Node.js against the same file compiled by js2,
 * for WasmGC and for linear memory, in Node.js and in Wasmtime. What each figure means: `SCENARIOS` in
 * scripts/lib/acorn-benchmark.mjs. Every sample of a first parse is a fresh process; starting Node.js or Wasmtime
 * itself is not in it. Node.js translates the module to machine code while it runs; Wasmtime loads machine code made
 * beforehand, which is how each is used.
 *
 * Needs `pnpm run build:compiler-bundle` and cargo. Writes benchmarks/results/acorn-benchmark.json.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupAcorn } from "../tests/dogfood/setup-acorn.mjs";
import { compilePreparedBenchmark, PREPARED_COMPILER_PATH } from "./compiler-bundle.mjs";
import {
  ACORN_BENCHMARK_FILE,
  acornProgram,
  JAVASCRIPT_LANE,
  laneRows,
  validateAcornBenchmark,
  WASM_LANES,
} from "./lib/acorn-benchmark.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const COLD_PROCESSES = 9;
const WARM_PARSES = 11;
/** Node.js needs repetitions to reach its fastest code; Wasmtime's code does not change. */
const WARMUP_PARSES = { node: 100, wasmtime: 5 };

const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

function run(command, args) {
  return execFileSync(command, args.map(String), { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

function buildWasmtimeHost() {
  const directory = join(ROOT, "benchmarks/wasmtime-cold-host");
  run("cargo", ["build", "--release", "--bin", "acorn", "--manifest-path", join(directory, "Cargo.toml")]);
  return join(process.env.CARGO_TARGET_DIR ?? join(directory, "target"), "release/acorn");
}

const work = mkdtempSync(join(tmpdir(), "acorn-benchmark-"));
try {
  const { entryModulePath: acornFile, version } = setupAcorn();
  const acornSource = readFileSync(acornFile, "utf8");
  const oneLine = join(work, "one-line.js");
  writeFileSync(oneLine, "export const answer = 42;\n");
  const wasmtimeHost = buildWasmtimeHost();

  const measureOnce = (host, parser, source, warmup, measured) => {
    const [command, first] =
      host === "wasmtime" ? [wasmtimeHost, "run"] : [process.execPath, join(ROOT, "scripts/acorn-bench-child.mjs")];
    return JSON.parse(run(command, [first, parser, source, warmup, measured]));
  };

  /** The three figures of one lane in milliseconds, and the statements it found in Acorn's source. */
  const measureLane = (host, parser) => {
    const cold = (source) => {
      const samples = Array.from({ length: COLD_PROCESSES }, () => measureOnce(host, parser, source, 0, 0));
      return median(samples.map(({ coldMs }) => coldMs));
    };
    const { warmMs, statements } = measureOnce(host, parser, acornFile, WARMUP_PARSES[host], WARM_PARSES);
    return { times: { start: cold(oneLine), first: cold(acornFile), warm: median(warmMs) }, statements };
  };

  const builds = {};
  for (const target of new Set(WASM_LANES.map((lane) => lane.target))) {
    const build = await compilePreparedBenchmark(acornProgram(acornSource), { target, optimizeLevel: 3 });
    console.log(`[acorn] ${target}: ${build.ok ? `${build.binary.length} bytes` : build.error}`);
    if (build.ok) writeFileSync(join(work, `${target}.wasm`), build.binary);
    builds[target] = build;
  }

  const javascript = measureLane("node", acornFile);
  const measureWasm = ({ target, host }) => {
    const build = builds[target];
    if (!build.ok) return { error: build.error };
    try {
      let parser = join(work, `${target}.wasm`);
      if (host === "wasmtime") {
        run(wasmtimeHost, ["compile", parser, join(work, `${target}.cwasm`)]);
        parser = join(work, `${target}.cwasm`);
      }
      const lane = measureLane(host, parser);
      if (lane.statements === javascript.statements) return lane;
      return { error: `found ${lane.statements} statements instead of ${javascript.statements}` };
    } catch (error) {
      return { error: String(error?.message ?? error).split("\n")[0] };
    }
  };

  const document = {
    acornVersion: version,
    measuredAt: new Date().toISOString(),
    nodeVersion: process.version,
    wasmtimeVersion: run(wasmtimeHost, ["--version"]).trim(),
    compilerPath: PREPARED_COMPILER_PATH,
    javascriptBytes: acornSource.length,
    wasmBytes: Object.fromEntries(Object.entries(builds).map(([target, build]) => [target, build.binary?.length])),
    benchmarks: [
      ...laneRows(JAVASCRIPT_LANE, javascript, javascript.times),
      ...WASM_LANES.flatMap((lane) => laneRows(lane.name, measureWasm(lane), javascript.times)),
    ],
  };
  validateAcornBenchmark(document);
  const output = join(ROOT, ACORN_BENCHMARK_FILE);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(document, null, 2)}\n`);
  for (const { name, scenario, label, error } of document.benchmarks) {
    console.log(`[acorn] ${name}, ${scenario}: ${label}${error ? ` (${error})` : ""}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
