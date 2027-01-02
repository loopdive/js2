#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9235) Acorn, a real parser as published on npm: plain JavaScript in Node.js against the same file compiled by js2,
 * for WasmGC and for linear memory, in Node.js and in Wasmtime, and as a native program (#10056), and for
 * each target compiled again after sample runs. Each mode shares one Prepared program. Native consumes the
 * optimized Linear module. What each figure means: `SCENARIOS` in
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
import { build } from "esbuild";
import { medianRun } from "../benchmarks/cold/measure.mjs";
import { SCRIPT_GLOBAL, sourceBytes } from "../benchmarks/cold/script.mjs";
import { setupAcorn } from "../tests/dogfood/setup-acorn.mjs";
import { PREPARED_COMPILER_PATH, runNativeBenchmark } from "./compiler-bundle.mjs";
import {
  ACORN_BENCHMARK_FILE,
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

const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

const firstLine = (error) => String(error?.message ?? error).split("\n")[0];

function run(command, args) {
  return execFileSync(command, args.map(String), { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

function buildWasmtimeHost() {
  const directory = join(ROOT, "benchmarks/wasmtime-cold-host");
  try {
    run("cargo", ["build", "--release", "--bin", "acorn", "--manifest-path", join(directory, "Cargo.toml")]);
    const command = join(process.env.CARGO_TARGET_DIR ?? join(directory, "target"), "release/acorn");
    return { command, version: run(command, ["--version"]).trim() };
  } catch (error) {
    return { error: firstLine(error) };
  }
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

  const measureOnce = ({ host, parser, bridge }, source, warmup, measured) => {
    if (host === "native") {
      const run = { textFile: inUtf16(source), warmup, samples: measured };
      const { steps, result, sampleResult, samplesUs } = runNativeBenchmark(parser, run);
      if (measured && sampleResult !== result) throw new Error("statement count changed during measurement");
      return { steps, statements: Number(result), warmMs: samplesUs.map((sample) => sample / 1000) };
    }
    const [command, first] =
      host === "wasmtime"
        ? [wasmtimeHost.command, "run"]
        : [process.execPath, join(ROOT, "scripts/acorn-bench-child.mjs")];
    const args = [first, parser, source, warmup, measured];
    if (bridge) args.push(JSON.stringify(bridge));
    return JSON.parse(run(command, args));
  };

  /** The three figures of one lane in milliseconds, and the statements it found in Acorn's source. */
  const measureLane = (program) => {
    const cold = (source, expected) => {
      const samples = Array.from({ length: COLD_PROCESSES }, () => measureOnce(program, source, 0, 0));
      if (samples.some(({ statements }) => statements !== expected)) throw new Error("wrong cold statement count");
      const { us, steps } = medianRun(samples.map((sample) => sample.steps));
      if (!(us > 0 && Number.isFinite(us))) throw new Error("missing or invalid cold measurements");
      return { ms: us / 1000, steps };
    };
    const { warmMs, statements } = measureOnce(program, acornFile, WARMUP_PARSES[program.host], WARM_PARSES);
    if (warmMs.length !== WARM_PARSES || warmMs.some((ms) => !(ms > 0 && Number.isFinite(ms))))
      throw new Error("missing or invalid warm measurements");
    const [start, first] = [cold(oneLine, 1), cold(acornFile, statements)];
    const times = { start: start.ms, first: first.ms, warm: median(warmMs) };
    return { times, steps: { start: start.steps, first: first.steps }, statements };
  };

  // Compile a pair per mode. Never substitute a separately prepared target.
  const shared = {};
  const builds = {};
  const modes = {
    plain: { standalone: "standalone", linear: "linear", native: "native" },
    trained: { standalone: "trained", linear: "linear-trained", native: "native-trained" },
  };
  for (const [mode, targets] of Object.entries(modes)) {
    const directory = join(work, mode);
    try {
      const script = join(ROOT, "tests/dogfood/acorn-shared-benchmark.mjs");
      run(process.execPath, ["--max-old-space-size=8192", "--import", "tsx", script, directory, mode]);
      const manifest = JSON.parse(readFileSync(join(directory, "builds.json"), "utf8"));
      if (mode === "trained" && shared.plain && shared.plain.programSha256 !== manifest.programSha256)
        throw new Error("training changed the benchmark source graph");
      shared[mode] = manifest;
      for (const [name, target] of Object.entries(targets)) {
        const file = name === "native" ? "parser" : name + ".wasm";
        const build = { ...manifest[name], parser: join(directory, file) };
        if (name === "linear") build.bridge = manifest.bridge;
        console.log(`[acorn] ${target}: ${build.error ?? build.bytes + " bytes"}`);
        builds[target] = build;
      }
    } catch (error) {
      for (const target of Object.values(targets)) builds[target] = { error: firstLine(error) };
    }
  }

  const prepare = ({ target, host }) => {
    const { error, parser, bridge } = builds[target];
    if (error) return { error };
    if (host === "native") return { host, parser };
    if (host === "node") {
      if (target.startsWith("linear") && !bridge) return { error: "missing Linear UTF-16 bridge" };
      return { host, parser, bridge };
    }
    if (wasmtimeHost.error) return { error: wasmtimeHost.error };
    try {
      const compiled = join(work, target + ".cwasm");
      run(wasmtimeHost.command, ["compile", parser, compiled]);
      return { host, parser: compiled };
    } catch (error) {
      return { error: firstLine(error) };
    }
  };

  // Finish all code generation before timing the reference and the compiled programs.
  const programs = COMPILED_LANES.map(prepare);
  const script = join(work, "acorn.js");
  await build({ entryPoints: [acornFile], outfile: script, bundle: true, format: "iife", globalName: SCRIPT_GLOBAL });
  const javascript = {
    ...measureLane({ host: "node", parser: script }),
    bytes: await sourceBytes(acornSource),
  };
  if (javascript.statements !== 422) throw new Error("unexpected Acorn reference statement count");
  const measureCompiled = (program, { target }) => {
    if (program.error) return program;
    try {
      const lane = measureLane(program);
      if (lane.statements === javascript.statements) return { ...lane, bytes: builds[target].bytes };
      return { error: `found ${lane.statements} statements instead of ${javascript.statements}` };
    } catch (error) {
      return { error: firstLine(error) };
    }
  };

  const rows = ({ name, host, target }, result) => {
    const inputPath =
      name === JAVASCRIPT_LANE
        ? "javascript-string"
        : host === "wasmtime"
          ? "utf16-blocks-32"
          : host === "node" && !target.startsWith("linear")
            ? "utf16-blocks-64"
            : "utf16-copy";
    return laneRows(name, result, javascript).map((row) => ({ ...row, inputPath }));
  };

  const document = {
    acornVersion: version,
    measuredAt: new Date().toISOString(),
    nodeVersion: process.version,
    wasmtimeVersion: wasmtimeHost.version,
    compilerPath: PREPARED_COMPILER_PATH,
    javascriptBytes: acornSource.length,
    shared,
    wasmBytes: Object.fromEntries(Object.entries(builds).map(([target, build]) => [target, build.bytes])),
    benchmarks: [
      ...rows({ name: JAVASCRIPT_LANE }, javascript),
      ...COMPILED_LANES.flatMap((lane, i) => rows(lane, measureCompiled(programs[i], lane))),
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
