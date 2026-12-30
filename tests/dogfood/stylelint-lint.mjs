// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Run with node --max-old-space-size=12288 --stack-size=4000 --import tsx tests/dogfood/stylelint-lint.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { childLaneFailureDiagnostic } from "../../scripts/lib/npm-compat-perf.mjs";
import { renderHarnessThrownText } from "../../scripts/lib/wasm-exn-render.mjs";
import { setupNpmCompatCatalogPackage } from "./npm-compat-catalog.mjs";
import { getNpmCompatPerfSpec } from "./npm-compat-perf-specs.mjs";
import { isCli } from "./npm-workload-harness.mjs";
import { PACKAGE_ENTRY_LIMITS, packageEntryCompileOptions } from "./package-entry-harness.mjs";
import { UpstreamEmbedder } from "./upstream-embedder.mjs";

const inputs = [
  { code: "", answer: "true|1|no-empty-source:error:1:1" },
  { code: "a { color: red; }", answer: "false|0|" },
];
const PROBE_MARKER = "__JS2_STYLELINT_CASES__";

// Only the numeric Wasm boundary needs type annotations. Both drivers run the same package and rule.
function driver({ driverRoot, specifier }, typed) {
  const num = typed ? ":number" : "";
  const entry = join(driverRoot, typed ? "lint.ts" : "lint.mjs");
  const source = `import stylelint from ${JSON.stringify(specifier)};
let answer = "";
export function start(mode${num})${num} {
  answer = "";
  stylelint.lint({
    code: mode ? ${JSON.stringify(inputs[1].code)} : ${JSON.stringify(inputs[0].code)},
    config: { rules: { "no-empty-source": true } }
  }).then(result => {
    const warnings = result.results[0].warnings;
    answer = String(result.errored) + "|" + warnings.length + "|" +
      warnings.map(w => w.rule + ":" + w.severity + ":" + w.line + ":" + w.column).join(",");
  }, error => { answer = "rejected|" + String(error); });
  return 0;
}
export function size()${num} { return answer.length; }
export function unit(i${num})${num} { return answer.charCodeAt(i); }`;
  // The catalog owns this isolated directory and removes it on exit.
  writeFileSync(entry, source, { flag: "wx" });
  return entry;
}

async function lint(api, mode, embedder) {
  const before = performance.now();
  api.start(mode);
  if (embedder) {
    const status = await embedder.runUntil(() => api.size() > 0, 20000);
    if (status !== "settled") throw new Error(`stylelint.lint(${mode}) did not settle (${status})`);
  } else {
    while (!api.size() && performance.now() - before < 20000) await setImmediate();
  }
  const elapsed = performance.now() - before;
  const length = api.size();
  assert.ok(length > 0 && length < 4096, "missing or excessive lint output");
  const text = Array.from({ length }, (_, i) => String.fromCharCode(api.unit(i))).join("");
  return { text, elapsed };
}

async function instantiate(module) {
  const embedder = new UpstreamEmbedder(module);
  const instance = await WebAssembly.instantiate(module, embedder.imports);
  embedder.attach(instance);
  return { instance, embedder };
}

async function prepare() {
  const { compileProject } = await import("../../src/index.ts");
  const { packagePerfEntry } = await import("../../scripts/lib/npm-compat-driver-program.mjs");
  const setup = setupNpmCompatCatalogPackage("stylelint");
  const entry = packagePerfEntry(setup, getNpmCompatPerfSpec("stylelint"));
  const node = await import(pathToFileURL(driver(entry, false)).href);
  const start = performance.now();
  const result = await compileProject(driver(entry, true), {
    ...packageEntryCompileOptions("stylelint", setup.privateFs),
    prefer: "quick-build",
    resolve: {
      dynamicEntries: [
        "./node_modules/stylelint/lib/formatters/jsonFormatter.mjs",
        "./node_modules/stylelint/lib/rules/no-empty-source/index.mjs",
      ],
    },
  });
  const built = performance.now();
  if (!result.success) throw new Error(JSON.stringify(result.errors.slice(0, 5)));
  const module = await WebAssembly.compile(result.binary);
  const compiled = performance.now();
  const wasm = await instantiate(module);
  const timings = {
    version: setup.pin.version,
    bytes: result.binary.length,
    diagnostics: result.errors.length,
    compileMs: built - start,
    moduleMs: compiled - built,
    initMs: performance.now() - compiled,
  };
  return { node, module, wasm, timings };
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted.at(sorted.length / 2 - 1) + sorted.at(sorted.length / 2)) / 2;
}

async function benchmark({ node, wasm: { instance, embedder }, timings }) {
  const observations = [];
  for (let round = 0; round < 32; round++) {
    for (const mode of round % 2 ? [1, 0] : [0, 1]) {
      const row = { mode, round };
      for (const side of round % 4 < 2 ? ["wasm", "node"] : ["node", "wasm"]) {
        const { text, elapsed } =
          side === "node" ? await lint(node, mode) : await lint(instance.exports, mode, embedder);
        assert.equal(text, inputs[mode].answer);
        row[side] = elapsed;
      }
      observations.push(row);
    }
  }
  const warm = inputs.map(({ answer }, mode) => {
    const rows = observations.filter((row) => row.mode === mode && row.round >= 8);
    return {
      answer,
      pairs: rows.length,
      nodeMs: median(rows.map((r) => r.node)),
      wasmMs: median(rows.map((r) => r.wasm)),
      medianPairedSpeed: median(rows.map((r) => r.node / r.wasm)),
    };
  });
  return { ...timings, first: observations[0], warm, observations };
}

// Each CSS input counts once, independently of the timing CLI's warm-up and repeats.
async function compare({ node, module, wasm }) {
  const cases = [];
  for (const seed of inputs.keys()) {
    const reference = await lint(node, seed);
    const sample = { seed, expected: reference.text };
    wasm ??= await instantiate(module);
    try {
      const { text } = await lint(wasm.instance.exports, seed, wasm.embedder);
      if (text.startsWith("rejected|")) sample.error = text.slice("rejected|".length);
      else sample.actual = text;
    } catch (error) {
      if (!(error instanceof WebAssembly.Exception || error instanceof WebAssembly.RuntimeError)) throw error;
      sample.error = renderHarnessThrownText(error, wasm.instance);
      wasm = undefined; // A trap may have left this instance inconsistent.
    }
    cases.push(sample);
  }
  return cases;
}

function workloadTests(child) {
  if (child.error?.code === "ETIMEDOUT")
    throw new Error(`stylelint.lint exceeded the ${PACKAGE_ENTRY_LIMITS.timeoutMs}ms budget`);
  if (child.error) throw child.error;
  if (child.status !== 0)
    throw new Error(childLaneFailureDiagnostic("stylelint.lint", { ...child, output: child.stderr }));
  // Only the worker's own final record is evidence. The compiler and package can also write to stdout.
  const start = child.stdout.lastIndexOf(PROBE_MARKER);
  if (start < 0) throw new Error("Stylelint worker returned no comparisons");
  const cases = JSON.parse(child.stdout.slice(start + PROBE_MARKER.length).split(/\r?\n/, 1)[0]);
  if (!Array.isArray(cases) || cases.length !== inputs.length) throw new Error("Missing Stylelint comparisons");
  for (const [seed, sample] of cases.entries()) {
    if (sample?.seed !== seed || sample.expected !== inputs[seed].answer)
      throw new Error(`Unexpected Node result for Stylelint input ${seed}: ${sample?.expected}`);
    const threw = sample.error !== undefined;
    const result = threw ? sample.error : sample.actual;
    if (typeof result !== "string" || !result || (threw && sample.actual !== undefined))
      throw new Error(`Missing or invalid Wasm result for Stylelint input ${seed}`);
    sample.input = inputs[seed].code;
    sample.match = !threw && sample.actual === sample.expected;
  }
  return {
    kind: "api-workload",
    status: "measured",
    passed: cases.filter((c) => c.match).length,
    total: cases.length,
    cases,
  };
}

export function runHarness() {
  const { nodeArgs, timeoutMs } = PACKAGE_ENTRY_LIMITS;
  try {
    const child = spawnSync(
      process.execPath,
      [...nodeArgs, "--import", "tsx", fileURLToPath(import.meta.url), "--workload"],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
      },
    );
    return { tests: workloadTests(child) };
  } catch (error) {
    return { tests: { kind: "api-workload", status: "blocked", reason: renderHarnessThrownText(error) } };
  }
}

if (isCli(import.meta.url, process.argv[1])) {
  const workload = process.argv.includes("--workload");
  let prepared;
  try {
    prepared = await prepare();
    const result = workload ? await compare(prepared) : await benchmark(prepared);
    process.stdout.write((workload ? PROBE_MARKER : "") + JSON.stringify(result, null, workload ? 0 : 2) + "\n");
  } catch (error) {
    process.stderr.write(renderHarnessThrownText(error, prepared?.wasm.instance) + "\n");
    process.exitCode = 1;
  }
}
