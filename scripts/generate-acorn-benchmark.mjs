#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9235) Acorn, a real parser as published on npm: plain JavaScript in Node.js against the same file compiled by js2,
 * for WasmGC and for linear memory, in Node.js and in Wasmtime, and as a native program (#10056), and for
 * each target compiled again after sample runs. What each figure means: `SCENARIOS` in
 * scripts/lib/acorn-benchmark.mjs. Every sample of a first parse is a fresh process; starting Node.js or Wasmtime
 * itself is not in it. Node.js translates the module to machine code while it runs; Wasmtime loads machine code made
 * beforehand, which is how each is used.
 *
 * Needs `pnpm run build:compiler-bundle` and cargo. Writes benchmarks/results/acorn-benchmark.json.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupAcorn } from "../tests/dogfood/setup-acorn.mjs";
import {
  buildNativeBenchmark,
  compilePreparedBenchmark,
  LINEAR_COMPILE,
  NATIVE_COMPILE,
  PREPARED_COMPILER_PATH,
  runNativeBenchmark,
  textDriver,
  textModule,
} from "./compiler-bundle.mjs";
import {
  ACORN_BENCHMARK_FILE,
  acornProgram,
  COMPILED_LANES,
  JAVASCRIPT_LANE,
  laneRows,
  validateAcornBenchmark,
} from "./lib/acorn-benchmark.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const COLD_PROCESSES = 9;
const WARM_PARSES = 11;
/** Node.js needs repetitions to reach its fastest code; the code of the others does not change. */
const WARMUP_PARSES = { node: 100, wasmtime: 5, native: 5 };

/** How a target is compiled, where that is not its name alone. */
const COMPILE = { linear: LINEAR_COMPILE, native: NATIVE_COMPILE };

const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

const firstLine = (error) => String(error?.message ?? error).split("\n")[0];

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

  /** The native program reads the text as the host's strings are, in UTF-16. */
  const inUtf16 = (source) => {
    const file = join(work, `${basename(source)}.utf16`);
    writeFileSync(file, readFileSync(source, "utf8"), "utf16le");
    return file;
  };

  const measureOnce = (host, parser, source, warmup, measured) => {
    if (host === "native") {
      const run = { textFile: inUtf16(source), warmup, samples: measured };
      const { us, result, sampleResult, samplesUs } = runNativeBenchmark(parser, run);
      if (measured && sampleResult !== result) throw new Error("statement count changed during measurement");
      return { coldMs: us / 1000, statements: Number(result), warmMs: samplesUs.map((sample) => sample / 1000) };
    }
    const [command, first] =
      host === "wasmtime" ? [wasmtimeHost, "run"] : [process.execPath, join(ROOT, "scripts/acorn-bench-child.mjs")];
    return JSON.parse(run(command, [first, parser, source, warmup, measured]));
  };

  /** The three figures of one lane in milliseconds, and the statements it found in Acorn's source. */
  const measureLane = (host, parser) => {
    const cold = (source, expected) => {
      const samples = Array.from({ length: COLD_PROCESSES }, () => measureOnce(host, parser, source, 0, 0));
      if (samples.some(({ statements }) => statements !== expected)) throw new Error("wrong cold statement count");
      return median(samples.map(({ coldMs }) => coldMs));
    };
    const { warmMs, statements } = measureOnce(host, parser, acornFile, WARMUP_PARSES[host], WARM_PARSES);
    if (warmMs.length !== WARM_PARSES || warmMs.some((ms) => !(ms > 0 && Number.isFinite(ms))))
      throw new Error("missing or invalid warm measurements");
    return { times: { start: cold(oneLine, 1), first: cold(acornFile, statements), warm: median(warmMs) }, statements };
  };

  /** Its own process, because the training needs TypeScript sources that Node.js alone does not load. */
  const trainedBuild = (target) => {
    const directory = join(work, target);
    const script = target === "trained" ? "acorn-profiled-benchmark.mjs" : "acorn-linear-profiled.mjs";
    try {
      run(process.execPath, ["--import", "tsx", join(ROOT, "tests/dogfood", script), directory, target]);
      return { ok: true, binary: readFileSync(join(directory, "trained.wasm")) };
    } catch (error) {
      return { ok: false, error: firstLine(error) };
    }
  };

  const builds = {};
  for (const target of new Set(COMPILED_LANES.map((lane) => lane.target))) {
    const build = target.endsWith("trained")
      ? trainedBuild(target)
      : await compilePreparedBenchmark(
          acornProgram(acornSource, target === "native" ? { driver: textDriver, files: textModule } : undefined),
          { target, ...COMPILE[target], optimizeLevel: 3 },
        );
    if (build.ok && build.optimized === false) throw new Error(build.optimizeWarning || `unoptimized ${target}`);
    console.log(`[acorn] ${target}: ${build.ok ? `${build.binary.length} bytes` : build.error}`);
    if (build.ok) writeFileSync(join(work, `${target}.wasm`), build.binary);
    builds[target] = build;
  }

  const prepare = ({ target, host }) => {
    const build = builds[target];
    if (!build.ok) return { error: build.error };
    try {
      let parser = join(work, `${target}.wasm`);
      if (host === "wasmtime") {
        run(wasmtimeHost, ["compile", parser, join(work, `${target}.cwasm`)]);
        parser = join(work, `${target}.cwasm`);
      } else if (target === "native-trained") {
        parser = join(work, target, "parser");
      } else if (host === "native") {
        parser = join(work, "acorn");
        buildNativeBenchmark(build.binary, parser, { entry: "parseSource", takesText: "utf16", stableResult: true });
      }
      return { parser };
    } catch (error) {
      return { error: firstLine(error) };
    }
  };

  // Finish all code generation before timing the reference and the compiled programs.
  const programs = COMPILED_LANES.map(prepare);
  const javascript = measureLane("node", acornFile);
  const measureCompiled = ({ host }, { parser, error }) => {
    if (!parser) return { error };
    try {
      const lane = measureLane(host, parser);
      if (lane.statements === javascript.statements) return lane;
      return { error: `found ${lane.statements} statements instead of ${javascript.statements}` };
    } catch (error) {
      return { error: firstLine(error) };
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
      ...COMPILED_LANES.flatMap((lane, i) => laneRows(lane.name, measureCompiled(lane, programs[i]), javascript.times)),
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
  if (process.argv.includes("--keep-builds")) console.log(`[acorn] retained builds in ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
