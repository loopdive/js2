// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The Acorn benchmark's program, lanes and rows (#9235). Pure: the generator measures, the lifecycle validates. */
import { runtimeInputDriver } from "../../tests/dogfood/acorn-runtime-input.mjs";

export const ACORN_BENCHMARK_FILE = "benchmarks/results/acorn-benchmark.json";

/** What every lane passes to Acorn's `parse`. */
export const PARSE_OPTIONS = Object.freeze({ ecmaVersion: 2025, sourceType: "module" });

/** The compiled program: Acorn as published, and exports that take the text to parse after the module was loaded. */
export const acornProgram = (acornModule, { driver = runtimeInputDriver, files = {} } = {}) => ({
  files: {
    ...files,
    "acorn.mjs": acornModule,
    "entry.ts": `import { parse } from "./acorn.mjs";
${driver}
export function parseSource(): number {
  const text = runtimeInputBuffer.source;
  const ast = parse(text, ${JSON.stringify(PARSE_OPTIONS)});
  return ast.end === text.length ? +ast.body.length : -1;
}
`,
  },
  entry: "entry.ts",
});

export const JAVASCRIPT_LANE = "JavaScript, Node.js";

/**
 * Each trained build uses the same two external source files. A target can run on multiple hosts.
 */
export const COMPILED_LANES = Object.freeze(
  [
    { name: "Native", target: "native", host: "native" },
    { name: "Native, trained on sample runs", target: "native-trained", host: "native" },
    { name: "Linear memory, Wasmtime", target: "linear", host: "wasmtime" },
    { name: "Linear memory, Wasmtime, trained on sample runs", target: "linear-trained", host: "wasmtime" },
    { name: "Linear memory, Node.js", target: "linear", host: "node" },
    { name: "Linear memory, Node.js, trained on sample runs", target: "linear-trained", host: "node" },
    { name: "WasmGC, Node.js", target: "standalone", host: "node" },
    { name: "WasmGC, Node.js, trained on sample runs", target: "trained", host: "node" },
    { name: "WasmGC, Wasmtime", target: "standalone", host: "wasmtime" },
    { name: "WasmGC, Wasmtime, trained on sample runs", target: "trained", host: "wasmtime" },
  ].map(Object.freeze),
);

/**
 * `start`: a fresh process, from opening the parser's file to the first finished parse, of a one-line file.
 * `first`: the same with Acorn's own source as the text. `warm`: one of many later parses of that source.
 */
export const SCENARIOS = Object.freeze(["start", "first", "warm"]);

const formatMs = (ms) => `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;

/**
 * The chart rows of one lane; a lane that failed keeps its rows, named "failed" (#3904). The `steps` (#11078) of the two
 * first parses are those of benchmarks/cold/measure.mjs.
 */
export function laneRows(name, { times, steps, bytes, error }, javascript) {
  return SCENARIOS.map((scenario) => ({
    name,
    path: "acorn",
    scenario,
    jsUs: javascript.times[scenario] * 1000,
    jsSteps: javascript.steps?.[scenario],
    jsBytes: javascript.bytes,
    ...(error
      ? { error, label: "failed" }
      : {
          wasmUs: times[scenario] * 1000,
          wasmSteps: steps?.[scenario],
          wasmBytes: bytes,
          label: formatMs(times[scenario]),
        }),
  }));
}

/** The lanes that `document` holds: a file measured before a lane was added is still published without it. */
export const lanesIn = (document) =>
  COMPILED_LANES.filter((lane) => document?.benchmarks?.some(({ name }) => name === lane.name));

/** Throws unless `document` holds each of `compiled` in every scenario, each measured or failed with a message. */
export function validateAcornBenchmark(document, compiled = COMPILED_LANES) {
  const rows = document?.benchmarks;
  if (!Array.isArray(rows)) throw new Error(`${ACORN_BENCHMARK_FILE}.benchmarks must be an array`);
  const lanes = [JAVASCRIPT_LANE, ...compiled.map(({ name }) => name)];
  const expected = lanes.flatMap((name) => SCENARIOS.map((scenario) => `${name}:${scenario}`));
  const actual = rows.map(({ name, scenario }) => `${name}:${scenario}`);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${ACORN_BENCHMARK_FILE} must hold each lane in each scenario, got ${actual.join(", ")}`);
  }
  for (const { name, scenario, jsUs, wasmUs, error } of rows) {
    const measured = Number.isFinite(wasmUs) && wasmUs > 0;
    const failed = name !== JAVASCRIPT_LANE && typeof error === "string" && error.length > 0;
    if (!(Number.isFinite(jsUs) && jsUs > 0) || measured === failed) {
      throw new Error(`${ACORN_BENCHMARK_FILE} ${name}:${scenario} must be measured, or failed with an error`);
    }
  }
}
