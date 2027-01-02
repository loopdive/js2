// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { readFileSync } from "node:fs";
import { Script, createContext } from "node:vm";
import { spawnSync } from "node:child_process";

import { timed } from "../../benchmarks/cold/steps.mjs";

export function landingAuxiliaryRuntimeSource(source, arg, iterations = 1) {
  if (typeof source !== "string" || !source) throw new Error("auxiliary source must be non-empty");
  if (!Number.isFinite(arg)) throw new Error("auxiliary runtime argument must be finite");
  if (!Number.isSafeInteger(iterations) || iterations <= 0) {
    throw new Error("auxiliary batch iterations must be a positive safe integer");
  }
  const programBody = source
    .replace(/export const benchmark[\s\S]*?};\n/, "")
    .replace(/\bexport\s+function\s+run\b/, "function __benchRun");
  if (!programBody.includes("function __benchRun")) {
    throw new Error("unable to rewrite exported run() for auxiliary runtime wrapper");
  }
  const invocation = `__benchSink = (__benchSink + (__benchRun(${arg}) | 0)) | 0;`;
  const runBody =
    iterations === 1
      ? `  ${invocation}`
      : `  for (let __benchIteration = 0; __benchIteration < ${iterations}; __benchIteration++) {
    ${invocation}
  }`;
  return `${programBody}
let __benchSink = 0;
export function run() {
${runBody}
}
`;
}

export function normalizeBatchedRuntimeSamples(samplesMs, iterations) {
  if (!Array.isArray(samplesMs) || samplesMs.length === 0) {
    throw new Error("batched runtime samples must be a non-empty array");
  }
  if (!Number.isSafeInteger(iterations) || iterations <= 0) {
    throw new Error("batch iterations must be a positive safe integer");
  }
  if (samplesMs.some((sample) => typeof sample !== "number" || !Number.isFinite(sample) || sample <= 0)) {
    throw new Error("batched runtime samples must contain positive finite numbers");
  }
  return samplesMs.map((sample) => sample / iterations);
}

/** The program of a source file as a script whose `run` is a global. */
export const landingVmScriptSource = (sourcePath) =>
  readFileSync(sourcePath, "utf8")
    .replace(/export const benchmark[\s\S]*?};\n/, "")
    .replace(/\bexport\s+function\s+run\b/, "function run");

/**
 * Existing #1764 warm-V8 / fresh-context+compile cold methodology, in the steps of benchmarks/cold/steps.mjs. The fresh
 * context belongs to `init`, like the fresh instance of a module.
 */
export function landingNodeVmFreshCompileSample(sourcePath, arg) {
  const scriptSource = landingVmScriptSource(sourcePath);
  const [context, contextUs] = timed(() => createContext({}));
  const [script, startup] = timed(() => new Script(scriptSource, { filename: sourcePath }));
  const [, codeUs] = timed(() => script.runInContext(context));
  const [output, cold] = timed(() => context.run(arg));
  const steps = { startup, init: contextUs + codeUs, cold };
  return { wallMs: (startup + steps.init + cold) / 1000, steps, output };
}

/** Existing #1760 warmed-V8 child methodology. */
export function landingNodeWarmSample(childPath, sourcePath, arg) {
  const command = [process.execPath, childPath, "--mode=warm", sourcePath, String(arg)];
  const result = spawnSync(command[0], command.slice(1), {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`Node warm child failed (exit ${result.status}): ${(result.stderr ?? "").slice(0, 800)}`);
  }
  const parsed = JSON.parse(lastLine(result.stdout));
  if (
    typeof parsed?.medianMs !== "number" ||
    parsed.medianMs <= 0 ||
    !Array.isArray(parsed.samplesMs) ||
    parsed.samplesMs.some((sample) => typeof sample !== "number" || sample <= 0)
  ) {
    throw new Error(`Node warm child returned invalid samples: ${JSON.stringify(parsed)}`);
  }
  return { ...parsed, command };
}

/**
 * Runs of `run(arg)` in one Wasmtime process with a warm engine: each in a fresh store and instance (#1764), or with
 * `warm` all in the same instance (#10171).
 */
export function landingWasmtimeSamples(hostPath, wasmPath, arg, runs, options = {}) {
  const args = [];
  if (options.warm) args.push("--warm");
  if (options.component) args.push("--component");
  for (const preload of options.preloads ?? []) args.push("--preload", `${preload.name}=${preload.path}`);
  args.push(wasmPath, String(arg), String(runs));
  const command = [hostPath, ...args];
  const result = spawnSync(command[0], command.slice(1), {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`Wasmtime benchmark host failed (exit ${result.status}): ${(result.stderr ?? "").slice(0, 800)}`);
  }
  const parsed = parseLandingWasmtimeColdHostOutput(result.stdout, runs);
  return { ...parsed, command };
}

/** The machine code is there before the request, so a fresh instance has nothing to load. */
const instanceSteps = (initMs, sampleMs) => ({ startup: 0, init: initMs * 1000, cold: (sampleMs - initMs) * 1000 });

export function parseLandingWasmtimeColdHostOutput(stdout, runs) {
  const parsed = JSON.parse(lastLine(stdout));
  if (
    !Array.isArray(parsed?.samplesMs) ||
    parsed.samplesMs.length !== runs ||
    parsed.samplesMs.some((sample) => typeof sample !== "number" || sample <= 0) ||
    !Array.isArray(parsed.outputs) ||
    parsed.outputs.length !== runs ||
    parsed.outputs.some((output) => output !== null && (typeof output !== "number" || !Number.isFinite(output)))
  ) {
    throw new Error(
      `Wasmtime cold host did not return ${runs} positive samples and outputs: ${JSON.stringify(parsed)}`,
    );
  }
  const { samplesMs, initMs, outputs } = parsed;
  return { samplesMs, steps: initMs.map((init, index) => instanceSteps(init, samplesMs[index])), outputs };
}

function lastLine(value) {
  const line = String(value).trim().split("\n").filter(Boolean).at(-1);
  if (!line) throw new Error("timing command produced no output");
  return line;
}
