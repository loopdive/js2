#!/usr/bin/env node
/**
 * Generates the Wasmtime-vs-V8 per-request comparison data for the
 * homepage and the benchmark page (benchmark-speed-data.js).
 *
 * The page positions this as a generic edge-serverless comparison between
 * two production runtime architectures: an AOT-compiled Wasm edge runtime
 * vs a V8-isolate edge runtime. Both run untrusted code per request, but
 * with very different cost models for fresh-vs-reused execution contexts. No
 * specific commercial platform is named — the lanes describe the
 * *architecture/scenario*, not a product.
 *
 * js2 compiles each program for WasmGC (`wasmUs`) and for linear memory
 * (`linearUs`, #10171), on the Prepared path. Both run in the same host.
 *
 * Two scenarios per program (8 rows total):
 *
 *   1. **Per-request cold (warm engine, fresh context/instance)**
 *      Models the representative edge-serverless cold request: the engine is
 *      already resident in a long-lived host process, and the request pays
 *      only for its own execution context / instance plus the first call.
 *      - JS lane (#1764): primary `jsUs` is a dependency-free lower bound:
 *        one long-lived Node/V8 process, and per measured request:
 *        `vm.createContext()`, `new vm.Script(program)`, and
 *        `script.runInContext(ctx)` for the first `run(arg)`. A Node `vm`
 *        Context is lighter than a true V8 isolate because it shares the
 *        host isolate's heap and built-ins, so it under-counts the real
 *        isolate-per-request allocation. The JSON also records
 *        `jsCompiledContextUs`, a compiled-once / new-context-per-request
 *        sensitivity number. A fresh `worker_threads` Worker would be the
 *        heavier upper-bound analog (own thread/event loop/heap), but this
 *        generator does not emit that row by default to keep refreshes cheap.
 *      - Wasm lane (#1764): primary `wasmUs` comes from the committed Rust
 *        host in `benchmarks/wasmtime-cold-host`. The host owns a warm
 *        Wasmtime `Engine` plus a Cranelift-compiled `Module`; per measured
 *        request it creates a fresh `Store` + `Instance` and calls
 *        `run(arg)` once. This intentionally removes OS-process startup and
 *        uses Wasmtime/Cranelift, not Node's host WebAssembly engine. The
 *        `wasmtime run` CLI cannot model pooling because every CLI
 *        invocation starts a fresh process, so the generator builds and
 *        shells out to this embedding host for the cold lane.
 *
 *   2. **Warm isolate / reused instance (steady state)**
 *      Models the common-case edge request: the runtime has already served a
 *      request, the isolate/instance is reused, optimizing tiers have
 *      completed.
 *      - Wasm lane (#10171): the same host calls `run(arg)` again and again
 *        on one instance; the first calls are left out.
 *      - JS lane: spawn `node` once, call `mod.run(arg)` WARMUP times so
 *        TurboFan tiers up, then time MEASURED more in-process iterations
 *        and report the median. This is what a warm V8-isolate edge runtime
 *        actually pays once an optimizing tier has built up.
 *
 * Why no Pulley / no-JIT lane: Pulley is a portability/dev tool in
 * Wasmtime, not a production serverless config (production Wasm edge runtimes
 * use Cranelift-compiled native code). Including it confused the message;
 * the genuine comparison is Cranelift AOT vs V8 JIT.
 *
 * ## Javy + StarlingMonkey lanes
 *
 * The hot-runtime JSON also carries `javyUs` and `starlingMonkeyUs` per row
 * so the landing-page chart can render four lanes: js2wasm AOT, V8 with JIT,
 * Javy (interpreter), StarlingMonkey (engine). These comparison controls are
 * post-merge and change-scoped: PR gates always select `inherit`; a relevant
 * main revision selects `BENCHMARK_AUXILIARY_MODE=measure` to rebuild and
 * measure them. `inherit` retains the last accepted runtime and size values
 * with their source SHA.
 *
 * For the cold rows those auxiliary lanes now use the same #1764 method as
 * the AOT lane: one Rust/Wasmtime embedding process owns a warm Engine and
 * compiled artifact(s), and every measured sample creates a fresh Store +
 * Instance before calling `run()` once. Javy is generated as a dynamic-link
 * core Wasm module plus a preloaded `javy-default-plugin-v3` module; both are
 * compiled once by the host. StarlingMonkey is generated as a ComponentizeJS
 * component with Wizer + Weval AOT and instantiated through Wasmtime's
 * component API. Javy v8.1.1 only supports WIT exports with no parameters and
 * no return values, so both auxiliary cold lanes use a fixed-argument wrapper:
 * `run()` calls the benchmark body with the same `runtimeArg` used by the
 * AOT/V8 rows and stores the result in a module global.
 *
 * Javy's dynamic module is single-entry and cannot be called repeatedly on
 * one instance. Warm auxiliary artifacts therefore batch several benchmark
 * calls inside one exported `run()`. Each outer sample uses a fresh instance;
 * the measured batch duration is divided by its iteration count, amortizing
 * instance/first-call overhead without unsupported host-level re-entry.
 *
 * Requirements: Rust/Cargo for the Wasmtime embedding host; Node.js for the
 * JS/V8 lanes and compiler bundle; @bytecodealliance/componentize-js for the
 * StarlingMonkey cold lane; `JAVY_BIN=/path/to/javy` or `javy` on PATH for
 * the Javy cold lane and displayed module-size artifact; competitive programs under
 * `website/public/benchmarks/competitive/programs/*.js`.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Script, createContext } from "node:vm";
import {
  compilePreparedBenchmark,
  LINEAR_COMPILE,
  PREPARED_COMPILER_PATH,
  typedEntryProgram,
} from "./compiler-bundle.mjs";
import { medianRun } from "../benchmarks/cold/measure.mjs";
import { sourceBytes } from "../benchmarks/cold/script.mjs";
import { LANDING_BENCHMARK_PROGRAMS } from "./lib/landing-benchmark-corpus.mjs";
import { buildLandingModuleSizeRows } from "./lib/landing-module-size.mjs";
import {
  landingAuxiliaryRuntimeSource,
  landingNodeVmFreshCompileSample,
  landingNodeWarmSample,
  landingWasmtimeSamples,
  normalizeBatchedRuntimeSamples,
} from "./lib/landing-runtime-timing.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const ARTIFACT_DIR = resolve(ROOT, ".tmp", "wasmtime-hot-runtime");
const CHILD_JS_PATH = resolve(import.meta.dirname, "wasmtime-bench-child-js.mjs");
const COMPONENTIZE_JS_PATH = resolve(ROOT, "node_modules", ".bin", "componentize-js");
const WASMTIME_COLD_HOST_DIR = resolve(ROOT, "benchmarks", "wasmtime-cold-host");
const WASMTIME_COLD_HOST_MANIFEST = resolve(WASMTIME_COLD_HOST_DIR, "Cargo.toml");
const WASMTIME_COLD_HOST_TARGET_DIR = resolve(WASMTIME_COLD_HOST_DIR, "target");
const WASMTIME_COLD_HOST_BIN = resolve(
  WASMTIME_COLD_HOST_TARGET_DIR,
  "release",
  process.platform === "win32" ? "wasmtime-cold-host.exe" : "wasmtime-cold-host",
);

const RESULTS_PATH = resolve(ROOT, "benchmarks", "results", "wasm-host-wasmtime-hot-runtime.json");
const PUBLIC_PATH = resolve(ROOT, "website", "public", "benchmarks", "results", "wasm-host-wasmtime-hot-runtime.json");
const MODULE_SIZE_RESULTS_PATH = resolve(ROOT, "benchmarks", "results", "wasm-host-wasmtime-module-size-per-test.json");
const MODULE_SIZE_PUBLIC_PATH = resolve(
  ROOT,
  "website",
  "public",
  "benchmarks",
  "results",
  "wasm-host-wasmtime-module-size-per-test.json",
);
const AUXILIARY_MODE = process.env.BENCHMARK_AUXILIARY_MODE || "measure";
const AUXILIARY_RUNTIME_BASELINE = process.env.BENCHMARK_AUXILIARY_RUNTIME_BASELINE;
const AUXILIARY_SIZE_BASELINE = process.env.BENCHMARK_AUXILIARY_SIZE_BASELINE;
const AUXILIARY_SOURCE_SHA = process.env.BENCHMARK_AUXILIARY_SOURCE_SHA;

/** What js2 compiles each program for, and the name of its times in a row. */
const COMPILED_LANES = { wasm: { target: "standalone" }, linear: LINEAR_COMPILE };

const WARMUP_RUNS = 2;
const MEASURED_RUNS = 7;

// Keep each single-entry auxiliary batch long enough to amortize instance
// setup but bounded on the slow interpreter lane. These counts target roughly
// 0.5–5 seconds per outer sample using the verified cold-lane runtimes.
const AUX_WARM_BATCH_ITERATIONS = Object.freeze({
  fib: 2,
  "fib-recursive": 8,
  "array-sum": 8,
  "string-hash": 16,
});

const WARM_LANES_PROVENANCE =
  "warm javyUs/starlingMonkeyUs measured by scripts/generate-wasmtime-hot-runtime.mjs with " +
  "benchmarks/wasmtime-cold-host: warm Wasmtime Engine + compiled artifacts, fresh Store + " +
  "Instance per outer sample, and a single-entry in-component batch normalized to per-call time. " +
  "This avoids unsupported Javy module re-entry. Javy uses dynamic-link with javy-default-plugin-v3; " +
  "StarlingMonkey uses ComponentizeJS + Wizer + Weval AOT.";
const COLD_LANES_PROVENANCE =
  "cold javyUs/starlingMonkeyUs measured by scripts/generate-wasmtime-hot-runtime.mjs with " +
  "benchmarks/wasmtime-cold-host: warm Wasmtime Engine + compiled artifacts, fresh Store + " +
  "Instance per sample, fixed-argument no-return wrapper for Javy WIT compatibility.";
const CARRIED_AUXILIARY_PROVENANCE =
  "javyUs/starlingMonkeyUs carried forward because the benchmark corpus, auxiliary wrappers and host, " +
  "componentizer dependency, and pinned runtime versions are unchanged.";
const AUX_WIT_SOURCE = `package local:bench;
world bench {
  export run: func();
}
`;

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stddev(values) {
  if (values.length <= 1) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function min(values) {
  return values.length === 0 ? 0 : Math.min(...values);
}

function max(values) {
  return values.length === 0 ? 0 : Math.max(...values);
}

function ensureWasmtimeColdHost() {
  try {
    execFileSync("cargo", ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    throw new Error("cargo not found on PATH. Install Rust/Cargo to build benchmarks/wasmtime-cold-host.");
  }

  execFileSync("cargo", ["build", "--release", "--manifest-path", WASMTIME_COLD_HOST_MANIFEST], {
    env: { ...process.env, CARGO_TARGET_DIR: WASMTIME_COLD_HOST_TARGET_DIR },
    stdio: ["ignore", "inherit", "inherit"],
  });
  return WASMTIME_COLD_HOST_BIN;
}

function resolveJavy() {
  const explicit = process.env.JAVY_BIN;
  const bin = explicit && explicit.trim() ? explicit : "javy";
  try {
    const version = execFileSync(bin, ["--version"], { stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
    return { bin, version };
  } catch (err) {
    if (explicit) {
      const stderr = err && typeof err === "object" && "stderr" in err ? String(err.stderr).slice(0, 400) : String(err);
      throw new Error(`JAVY_BIN is set but not executable (${explicit}): ${stderr}`);
    }
    console.warn("[javy] not found on PATH; cold Interpreter lane will be omitted.");
    return null;
  }
}

function ensureComponentizeJs() {
  if (!existsSync(COMPONENTIZE_JS_PATH)) {
    throw new Error("@bytecodealliance/componentize-js is not installed; run pnpm install and retry.");
  }
  return componentizeJsVersion();
}

function componentizeJsVersion() {
  try {
    const pkg = JSON.parse(
      readFileSync(resolve(ROOT, "node_modules", "@bytecodealliance", "componentize-js", "package.json")),
    );
    return `componentize-js ${pkg.version}`;
  } catch {
    return "componentize-js unknown";
  }
}

function ensureJavyPlugin(javy) {
  const pluginPath = resolve(ARTIFACT_DIR, "javy-default-plugin-v3.wasm");
  execFileSync(javy.bin, ["emit-plugin", "-o", pluginPath], { stdio: ["ignore", "pipe", "pipe"] });
  return pluginPath;
}

/** One module per lane, each at the path that `modules` names. */
async function compileProgram(id, source) {
  const program = typedEntryProgram(stripBenchmarkMetadata(source), [{ name: "run", arity: 1 }]);
  const modules = {};
  for (const [lane, options] of Object.entries(COMPILED_LANES)) {
    const { target } = options;
    const build = await compilePreparedBenchmark(program, { ...options, optimizeLevel: 3 });
    if (!build.ok) throw new Error(`Failed to compile ${id} for ${target}: ${build.error}`);
    if (build.optimizeWarning) console.warn(`[${id}] ${target}: ${build.optimizeWarning}`);
    modules[lane] = resolve(ARTIFACT_DIR, `${id}.${target}.wasm`);
    writeFileSync(modules[lane], build.binary);
  }
  return modules;
}

function stripBenchmarkMetadata(source) {
  return source.replace(/export const benchmark[\s\S]*?};\n/, "");
}

function compileStarlingMonkeyArtifact(wrapperPath, witPath, outputPath) {
  execFileSync(
    COMPONENTIZE_JS_PATH,
    [
      wrapperPath,
      "--wit",
      witPath,
      "--world-name",
      "bench",
      "--disable",
      "stdio",
      "random",
      "clocks",
      "http",
      "fetch-event",
      "--aot",
      "-o",
      outputPath,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
}

function compileJavyArtifact(javy, javyPluginPath, wrapperPath, witPath, outputPath) {
  execFileSync(
    javy.bin,
    [
      "build",
      "-C",
      "dynamic=y",
      "-C",
      `plugin=${javyPluginPath}`,
      "-C",
      `wit=${witPath}`,
      "-C",
      "wit-world=bench",
      "-C",
      "source=omitted",
      wrapperPath,
      "-o",
      outputPath,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
}

function buildAuxiliaryArtifacts({ programId, sourcePath, runtimeArg, javy, javyPluginPath, componentizeVersion }) {
  const warmBatchIterations = AUX_WARM_BATCH_ITERATIONS[programId];
  if (!Number.isSafeInteger(warmBatchIterations) || warmBatchIterations <= 1) {
    throw new Error(`Missing auxiliary warm batch size for ${programId}`);
  }
  const witPath = resolve(ARTIFACT_DIR, "aux-runtime-noarg.wit");
  writeFileSync(witPath, AUX_WIT_SOURCE);

  const source = readFileSync(sourcePath, "utf8");
  const coldWrapperPath = resolve(ARTIFACT_DIR, `${programId}.aux-cold.js`);
  const warmWrapperPath = resolve(ARTIFACT_DIR, `${programId}.aux-warm.js`);
  writeFileSync(coldWrapperPath, landingAuxiliaryRuntimeSource(source, runtimeArg));
  writeFileSync(warmWrapperPath, landingAuxiliaryRuntimeSource(source, runtimeArg, warmBatchIterations));

  const starlingMonkeyPath = resolve(ARTIFACT_DIR, `${programId}.starlingmonkey.cold.component.wasm`);
  const starlingMonkeyWarmPath = resolve(ARTIFACT_DIR, `${programId}.starlingmonkey.warm.component.wasm`);
  compileStarlingMonkeyArtifact(coldWrapperPath, witPath, starlingMonkeyPath);
  compileStarlingMonkeyArtifact(warmWrapperPath, witPath, starlingMonkeyWarmPath);

  const javyPath = resolve(ARTIFACT_DIR, `${programId}.javy.cold.dynamic.wasm`);
  const javyWarmPath = resolve(ARTIFACT_DIR, `${programId}.javy.warm.dynamic.wasm`);
  compileJavyArtifact(javy, javyPluginPath, coldWrapperPath, witPath, javyPath);
  compileJavyArtifact(javy, javyPluginPath, warmWrapperPath, witPath, javyWarmPath);

  return {
    javyPath,
    javyWarmPath,
    javyVersion: javy?.version ?? null,
    javyPluginPath,
    starlingMonkeyPath,
    starlingMonkeyWarmPath,
    warmBatchIterations,
    componentizeVersion,
    wrapper: "fixed-runtime-arg-no-return-wit",
    warmWrapper: "fixed-runtime-arg-single-entry-batch-no-return-wit",
  };
}

function makeVmScriptSource(sourcePath) {
  const source = readFileSync(sourcePath, "utf8");
  const programBody = source
    .replace(/export const benchmark[\s\S]*?};\n/, "")
    .replace(/\bexport\s+function\s+run\b/, "function run");
  return `${programBody}\nrun(globalThis.__runtimeArg__);\n`;
}

/**
 * #1764: cold JS lower-bound lane. One long-lived Node/V8 process, and per
 * measured request: allocate a fresh vm Context, compile the program into a
 * Script, and run `run(arg)` once in that context. This avoids process
 * startup and captures context + compile + first-run cost against a warm V8.
 * A vm Context is lighter than a true isolate, so this is a lower bound.
 */
function timeNodeVmContextFreshCompile(sourcePath, arg, runs) {
  const samples = Array.from({ length: runs }, () => landingNodeVmFreshCompileSample(sourcePath, arg));
  return { samplesMs: samples.map(({ wallMs }) => wallMs), steps: samples.map(({ steps }) => steps) };
}

/**
 * #1764 sensitivity number: compile the Script once in the long-lived host,
 * then allocate a fresh vm Context per request and run once. This approximates
 * an embedder with an already-parsed code cache.
 */
function timeNodeVmContextCompiledOnce(sourcePath, arg, runs) {
  const script = new Script(makeVmScriptSource(sourcePath), { filename: sourcePath });
  const samplesMs = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const context = createContext({ __runtimeArg__: arg });
    const result = script.runInContext(context);
    const ms = performance.now() - t0;
    void result;
    samplesMs.push(ms);
  }
  return samplesMs;
}

const withoutWarmup = ({ samplesMs, steps }) => ({
  samplesMs: samplesMs.slice(WARMUP_RUNS),
  steps: steps.slice(WARMUP_RUNS),
});

/** The timed runs of an artifact in the Wasmtime host, without the first `WARMUP_RUNS`. */
function timeWasmtime(hostPath, wasmPath, arg, options) {
  const runs = landingWasmtimeSamples(hostPath, wasmPath, arg, WARMUP_RUNS + MEASURED_RUNS, options);
  return { ...withoutWarmup(runs), outputs: runs.outputs };
}

/** The timed runs of every compiled lane, after a check that each run returned what JavaScript returns. */
function timeCompiledLanes(hostPath, modules, program, options) {
  const expected = program.expectedFixedOutputs[program.fixedInputs.indexOf(program.runtimeArg)];
  return Object.fromEntries(
    Object.entries(modules).map(([lane, wasmPath]) => {
      const { outputs, ...runs } = timeWasmtime(hostPath, wasmPath, program.runtimeArg, options);
      const wrong = outputs.find((output) => output !== expected);
      if (wrong !== undefined) throw new Error(`${program.id} (${lane}) returned ${wrong} instead of ${expected}`);
      return [lane, runs];
    }),
  );
}

/**
 * Spawns one node process per outer sample. Inside each process, the child
 * warms TurboFan with WARMUP repeats then measures MEASURED in-process
 * iterations. The child's reported per-iteration median is treated as one
 * outer-sample value. Returns per-outer-sample milliseconds.
 */
function timeNodeWarmIter(sourcePath, arg, outerRuns) {
  const samplesMs = [];
  for (let i = 0; i < outerRuns; i++) {
    samplesMs.push(landingNodeWarmSample(CHILD_JS_PATH, sourcePath, arg).medianMs);
  }
  return samplesMs;
}

function addLaneSamples(row, key, samplesUs) {
  if (!Array.isArray(samplesUs) || samplesUs.length === 0) return;
  row[`${key}Us`] = median(samplesUs);
  row[`${key}MinUs`] = min(samplesUs);
  row[`${key}MaxUs`] = max(samplesUs);
  row[`${key}StdUs`] = stddev(samplesUs);
}

function buildRow({
  programId,
  scenario,
  wasmSamplesUs,
  linearSamplesUs,
  jsSamplesUs,
  extra = {},
  javySamplesUs = null,
  starlingMonkeySamplesUs = null,
}) {
  const ratioSamples = wasmSamplesUs.map(
    (us, i) => (jsSamplesUs[i] ?? jsSamplesUs[jsSamplesUs.length - 1]) / Math.max(us, 0.000001),
  );
  const row = {
    name: programId,
    scenario,
    compilerPath: PREPARED_COMPILER_PATH,
    wasmUs: median(wasmSamplesUs),
    jsUs: median(jsSamplesUs),
    wasmMinUs: min(wasmSamplesUs),
    wasmMaxUs: max(wasmSamplesUs),
    jsMinUs: min(jsSamplesUs),
    jsMaxUs: max(jsSamplesUs),
    wasmStdUs: stddev(wasmSamplesUs),
    jsStdUs: stddev(jsSamplesUs),
    ratioStd: stddev(ratioSamples),
    warmupRounds: WARMUP_RUNS,
    measuredRounds: MEASURED_RUNS,
    ...extra,
  };
  addLaneSamples(row, "linear", linearSamplesUs);
  addLaneSamples(row, "javy", javySamplesUs);
  addLaneSamples(row, "starlingMonkey", starlingMonkeySamplesUs);
  if ((row.javyUs || row.starlingMonkeyUs) && !row.lanesProvenance) {
    row.lanesProvenance = scenario === "cold" ? COLD_LANES_PROVENANCE : WARM_LANES_PROVENANCE;
  }
  return row;
}

async function moduleSizes(source, modules, auxiliarySizes) {
  return {
    jsBytes: await sourceBytes(stripBenchmarkMetadata(source)),
    aotBytes: statSync(modules.wasm).size,
    linearBytes: statSync(modules.linear).size,
    ...auxiliarySizes,
  };
}

function readJsonArray(path, label) {
  if (!path) throw new Error(`${label} path is required when BENCHMARK_AUXILIARY_MODE=inherit`);
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${label} must contain a non-empty array`);
  return value;
}

function loadInheritedAuxiliaryData() {
  if (!/^[0-9a-f]{40}$/.test(AUXILIARY_SOURCE_SHA || "")) {
    throw new Error("BENCHMARK_AUXILIARY_SOURCE_SHA must be a full Git SHA when inheriting auxiliary data");
  }
  return {
    runtimeRows: readJsonArray(AUXILIARY_RUNTIME_BASELINE, "auxiliary runtime baseline"),
    moduleSizeRows: readJsonArray(AUXILIARY_SIZE_BASELINE, "auxiliary module-size baseline"),
  };
}

function inheritedRuntimeFields(runtimeRows, programId, scenario) {
  const matches = runtimeRows.filter((row) => row?.name === programId && row?.scenario === scenario);
  if (matches.length !== 1)
    throw new Error(`Expected one inherited auxiliary runtime row for ${programId}:${scenario}`);
  const inherited = {};
  for (const [key, value] of Object.entries(matches[0])) {
    if (/^(javy|starlingMonkey|auxiliary)/.test(key)) inherited[key] = value;
  }
  for (const key of ["javyUs", "starlingMonkeyUs"]) {
    if (!Number.isFinite(inherited[key]) || inherited[key] <= 0) {
      throw new Error(`Inherited auxiliary runtime row ${programId}:${scenario} is missing ${key}`);
    }
  }
  inherited.auxiliaryMeasurement = "carried-forward-unchanged-inputs";
  inherited.auxiliarySourceSha =
    typeof inherited.auxiliarySourceSha === "string" && /^[0-9a-f]{40}$/.test(inherited.auxiliarySourceSha)
      ? inherited.auxiliarySourceSha
      : AUXILIARY_SOURCE_SHA;
  inherited.lanesProvenance = `${CARRIED_AUXILIARY_PROVENANCE} Source: ${inherited.auxiliarySourceSha}.`;
  return inherited;
}

function inheritedModuleSizes(moduleSizeRows, programId) {
  const find = (name) => moduleSizeRows.find((row) => row?.path === programId && row?.name === name);
  const interpreterBytes = find("Interpreter")?.value;
  const engineBytes = find("Engine")?.value;
  if (!Number.isSafeInteger(interpreterBytes) || interpreterBytes <= 0) {
    throw new Error(`Inherited module-size rows are missing Interpreter:${programId}`);
  }
  if (!Number.isSafeInteger(engineBytes) || engineBytes <= 0) {
    throw new Error(`Inherited module-size rows are missing Engine:${programId}`);
  }
  return { interpreterBytes, engineBytes };
}

function writeOutputs(runtimeRows, moduleSizeRows) {
  const runtimeJson = JSON.stringify(runtimeRows, null, 2) + "\n";
  const moduleSizeJson = JSON.stringify(moduleSizeRows, null, 2) + "\n";
  const outputs = [
    [RESULTS_PATH, runtimeJson],
    [PUBLIC_PATH, runtimeJson],
    [MODULE_SIZE_RESULTS_PATH, moduleSizeJson],
    [MODULE_SIZE_PUBLIC_PATH, moduleSizeJson],
  ];
  const temporaryPaths = [];
  try {
    for (const [path, contents] of outputs) {
      mkdirSync(dirname(path), { recursive: true });
      const temporaryPath = `${path}.tmp-${process.pid}`;
      writeFileSync(temporaryPath, contents);
      temporaryPaths.push([temporaryPath, path]);
    }
    for (const [temporaryPath, path] of temporaryPaths) renameSync(temporaryPath, path);
  } finally {
    for (const [temporaryPath] of temporaryPaths) rmSync(temporaryPath, { force: true });
  }
  for (const [path] of outputs) console.log(`Updated ${path}`);
}

function logLanes(programId, scenario, lanes) {
  for (const [lane, { samplesMs }] of Object.entries(lanes))
    console.log(`[${programId}] ${lane} ${scenario}... ${median(samplesMs).toFixed(3)} ms`);
}

async function main() {
  if (AUXILIARY_MODE !== "measure" && AUXILIARY_MODE !== "inherit") {
    throw new Error(`BENCHMARK_AUXILIARY_MODE must be measure or inherit, received ${AUXILIARY_MODE}`);
  }
  const inheritedAuxiliary = AUXILIARY_MODE === "inherit" ? loadInheritedAuxiliaryData() : null;
  process.stdout.write("Building Rust wasmtime cold host... ");
  const coldHostPath = ensureWasmtimeColdHost();
  process.stdout.write(`ok (${coldHostPath})\n`);
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  let componentizeVersion = null;
  let javy = null;
  let javyPluginPath = null;
  if (AUXILIARY_MODE === "measure") {
    componentizeVersion = ensureComponentizeJs();
    console.log(`Using ${componentizeVersion}`);
    javy = resolveJavy();
    if (!javy) {
      throw new Error("Javy is required to refresh the displayed auxiliary benchmarks; install javy or set JAVY_BIN.");
    }
    javyPluginPath = ensureJavyPlugin(javy);
    console.log(`Using ${javy.version}`);
  } else {
    console.log(`Carrying forward unchanged Javy and StarlingMonkey controls from ${AUXILIARY_SOURCE_SHA}`);
  }

  const rows = [];
  const moduleSizeRows = [];

  for (const program of LANDING_BENCHMARK_PROGRAMS) {
    process.stdout.write(`\n[${program.id}] compiling... `);
    const { runtimeArg } = program;
    const sourcePath = resolve(ROOT, program.sourcePath);
    const source = readFileSync(sourcePath, "utf8");
    const modules = await compileProgram(program.id, source);
    process.stdout.write(`runtimeArg=${runtimeArg}\n`);

    let auxArtifacts = null;
    let auxiliarySizes;
    if (AUXILIARY_MODE === "measure") {
      process.stdout.write(`[${program.id}] auxiliary cold + warm artifacts... `);
      auxArtifacts = buildAuxiliaryArtifacts({
        programId: program.id,
        sourcePath,
        runtimeArg,
        javy,
        javyPluginPath,
        componentizeVersion,
      });
      process.stdout.write(`ok\n`);
      auxiliarySizes = {
        interpreterBytes: statSync(auxArtifacts.javyPath).size,
        engineBytes: statSync(auxArtifacts.starlingMonkeyPath).size,
      };
    } else {
      auxiliarySizes = inheritedModuleSizes(inheritedAuxiliary.moduleSizeRows, program.id);
    }
    const sizes = await moduleSizes(source, modules, auxiliarySizes);
    moduleSizeRows.push(...buildLandingModuleSizeRows({ programId: program.id, ...sizes }));

    // Cold path (#1764): warm engine / fresh context-or-instance per request,
    // no OS-process startup in the measured samples.
    const compiledCold = timeCompiledLanes(coldHostPath, modules, program);
    logLanes(program.id, "cold (fresh store+instance)", compiledCold);

    process.stdout.write(`[${program.id}] v8 cold (vm context + fresh compile)... `);
    const v8Cold = withoutWarmup(timeNodeVmContextFreshCompile(sourcePath, runtimeArg, WARMUP_RUNS + MEASURED_RUNS));
    process.stdout.write(`${median(v8Cold.samplesMs).toFixed(3)} ms\n`);

    process.stdout.write(`[${program.id}] v8 cold sensitivity (vm context + compiled script)... `);
    const v8CompiledContextMs = timeNodeVmContextCompiledOnce(
      sourcePath,
      runtimeArg,
      WARMUP_RUNS + MEASURED_RUNS,
    ).slice(WARMUP_RUNS);
    process.stdout.write(`${median(v8CompiledContextMs).toFixed(3)} ms\n`);

    let javyColdMs = null;
    let starlingMonkeyColdMs = null;
    if (AUXILIARY_MODE === "measure") {
      process.stdout.write(`[${program.id}] javy cold (dynamic plugin fresh store+instance)... `);
      javyColdMs = timeWasmtime(coldHostPath, auxArtifacts.javyPath, runtimeArg, {
        preloads: [{ name: "javy-default-plugin-v3", path: auxArtifacts.javyPluginPath }],
      }).samplesMs;
      process.stdout.write(`${median(javyColdMs).toFixed(3)} ms\n`);

      process.stdout.write(`[${program.id}] starlingmonkey cold (component fresh store+instance)... `);
      starlingMonkeyColdMs = timeWasmtime(coldHostPath, auxArtifacts.starlingMonkeyPath, runtimeArg, {
        component: true,
      }).samplesMs;
      process.stdout.write(`${median(starlingMonkeyColdMs).toFixed(3)} ms\n`);
    }

    // Warm path (#10171): later calls of one instance, as V8's are later calls of one process.
    const compiledWarm = timeCompiledLanes(coldHostPath, modules, program, { warm: true });
    logLanes(program.id, "warm (one instance)", compiledWarm);

    process.stdout.write(`[${program.id}] v8 warm (in-process iter)... `);
    const v8WarmMs = timeNodeWarmIter(sourcePath, runtimeArg, MEASURED_RUNS);
    process.stdout.write(`${median(v8WarmMs).toFixed(2)} ms\n`);

    let javyWarmMs = null;
    let starlingMonkeyWarmMs = null;
    if (AUXILIARY_MODE === "measure") {
      process.stdout.write(`[${program.id}] javy warm (single-entry batch x${auxArtifacts.warmBatchIterations})... `);
      const javyWarmBatchMs = timeWasmtime(coldHostPath, auxArtifacts.javyWarmPath, runtimeArg, {
        preloads: [{ name: "javy-default-plugin-v3", path: auxArtifacts.javyPluginPath }],
      }).samplesMs;
      javyWarmMs = normalizeBatchedRuntimeSamples(javyWarmBatchMs, auxArtifacts.warmBatchIterations);
      process.stdout.write(`${median(javyWarmMs).toFixed(3)} ms\n`);

      process.stdout.write(
        `[${program.id}] starlingmonkey warm (single-entry batch x${auxArtifacts.warmBatchIterations})... `,
      );
      const starlingMonkeyWarmBatchMs = timeWasmtime(coldHostPath, auxArtifacts.starlingMonkeyWarmPath, runtimeArg, {
        component: true,
      }).samplesMs;
      starlingMonkeyWarmMs = normalizeBatchedRuntimeSamples(
        starlingMonkeyWarmBatchMs,
        auxArtifacts.warmBatchIterations,
      );
      process.stdout.write(`${median(starlingMonkeyWarmMs).toFixed(3)} ms\n`);
    }

    const toUs = (samples) => samples.map((ms) => ms * 1000);
    const coldAuxiliary =
      AUXILIARY_MODE === "measure"
        ? {
            auxiliaryMeasurement: "measured-current-run",
            auxiliaryColdWrapper: auxArtifacts.wrapper,
            javyColdMode: "rust-wasmtime-compile-once-dynamic-plugin-fresh-store-instance",
            javyColdEngine: "wasmtime-cranelift-quickjs-wasm-plugin",
            javyColdHost: "benchmarks/wasmtime-cold-host",
            javyVersion: auxArtifacts.javyVersion,
            starlingMonkeyColdMode: "rust-wasmtime-component-compile-once-fresh-store-instance",
            starlingMonkeyColdEngine: "componentize-js-starlingmonkey-weval",
            starlingMonkeyColdHost: "benchmarks/wasmtime-cold-host",
            starlingMonkeyComponentize: auxArtifacts.componentizeVersion,
          }
        : inheritedRuntimeFields(inheritedAuxiliary.runtimeRows, program.id, "cold");
    const warmAuxiliary =
      AUXILIARY_MODE === "measure"
        ? {
            auxiliaryMeasurement: "measured-current-run",
            auxiliaryWarmWrapper: auxArtifacts.warmWrapper,
            auxiliaryWarmBatchIterations: auxArtifacts.warmBatchIterations,
            javyWarmMode: "rust-wasmtime-fresh-dynamic-plugin-instance-single-entry-batch",
            javyWarmEngine: "wasmtime-cranelift-quickjs-wasm-plugin",
            javyWarmHost: "benchmarks/wasmtime-cold-host",
            javyVersion: auxArtifacts.javyVersion,
            starlingMonkeyWarmMode: "rust-wasmtime-fresh-component-instance-single-entry-batch",
            starlingMonkeyWarmEngine: "componentize-js-starlingmonkey-weval",
            starlingMonkeyWarmHost: "benchmarks/wasmtime-cold-host",
            starlingMonkeyComponentize: auxArtifacts.componentizeVersion,
          }
        : inheritedRuntimeFields(inheritedAuxiliary.runtimeRows, program.id, "warm");

    rows.push(
      buildRow({
        programId: program.id,
        scenario: "cold",
        wasmSamplesUs: toUs(compiledCold.wasm.samplesMs),
        linearSamplesUs: toUs(compiledCold.linear.samplesMs),
        jsSamplesUs: toUs(v8Cold.samplesMs),
        extra: {
          wasmSteps: medianRun(compiledCold.wasm.steps).steps,
          linearSteps: medianRun(compiledCold.linear.steps).steps,
          jsSteps: medianRun(v8Cold.steps).steps,
          // (#11082) Under the names of the lanes, as their times.
          wasmBytes: sizes.aotBytes,
          linearBytes: sizes.linearBytes,
          jsBytes: sizes.jsBytes,
          javyBytes: sizes.interpreterBytes,
          starlingMonkeyBytes: sizes.engineBytes,
          wasmColdMode: "rust-wasmtime-compile-once-fresh-store-instance",
          wasmColdEngine: "wasmtime-cranelift",
          wasmColdHost: "benchmarks/wasmtime-cold-host",
          jsColdMode: "node-vm-create-context-fresh-script",
          jsColdFidelity: "vm-context-lower-bound-vs-true-v8-isolate",
          jsCompiledContextUs: median(toUs(v8CompiledContextMs)),
          jsCompiledContextStdUs: stddev(toUs(v8CompiledContextMs)),
          ...coldAuxiliary,
        },
        javySamplesUs: javyColdMs ? toUs(javyColdMs) : null,
        starlingMonkeySamplesUs: starlingMonkeyColdMs ? toUs(starlingMonkeyColdMs) : null,
      }),
    );
    rows.push(
      buildRow({
        programId: program.id,
        scenario: "warm",
        wasmSamplesUs: toUs(compiledWarm.wasm.samplesMs),
        linearSamplesUs: toUs(compiledWarm.linear.samplesMs),
        jsSamplesUs: toUs(v8WarmMs),
        extra: {
          ...warmAuxiliary,
        },
        javySamplesUs: javyWarmMs ? toUs(javyWarmMs) : null,
        starlingMonkeySamplesUs: starlingMonkeyWarmMs ? toUs(starlingMonkeyWarmMs) : null,
      }),
    );
  }

  writeOutputs(rows, moduleSizeRows);

  try {
    rmSync(ARTIFACT_DIR, { recursive: true, force: true });
  } catch {
    // best-effort cleanup; .tmp is gitignored
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
