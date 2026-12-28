// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The section "Code from eval" of the benchmark page: a text that js2 can work out, and one that only exists at run
 * time, for which js2 links QuickJS. By hand, on an idle machine: `npx tsx scripts/generate-eval-benchmark.mts`.
 *
 * The other benchmarks compile with `compilePreparedBenchmark`, which links no engine. This one takes the public
 * `compile()`.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

import { measureCold } from "../benchmarks/cold/measure.mjs";
import { programScript, SCRIPT_GLOBAL } from "../benchmarks/cold/script.mjs";
import { buildNativeBenchmark, NATIVE_COMPILE, runNativeBenchmark } from "../src/benchmarks/native-program.js";
import { compile, type CompileOptions } from "../src/index.js";
import { EMBEDDER_CLOCK } from "../src/shared/contracts/host-time.js";

const ROOT = join(import.meta.dirname, "..");
const OUTPUT = join(ROOT, "website/public/benchmarks/results/runtime-eval.json");
/** Handed in with the call, so no optimizer can work out the answer. */
const TURNS = 10_000;
const COLD_ROUNDS = 9;
const WARM = { calls: 300, samples: 15, batch: 50 };

const SAMPLE_US = 20_000;
const NATIVE: CompileOptions = { ...NATIVE_COMPILE, environment: "wasi" };

const loop = (end: string) => `"let h = 0; for (let i = 0; i < ${end}; i++) h = (h * 31 + i) | 0; h"`;
const run = (text: string) => `export function run(n: number): number {\n  return eval(${text});\n}\n`;

/** LLVM optimizes no module with QuickJS, which has a memory of its own. */
const PROGRAMS: { id: string; source: string; linear: CompileOptions }[] = [
  { id: "known", source: run(loop("n")), linear: { target: "linear", optimizer: "llvm" } },
  { id: "run-time", source: run(loop('" + n + "')), linear: { target: "linear" } },
];

const median = (values: number[]) => values.toSorted((a, b) => a - b)[values.length >> 1]!;

async function moduleOf(source: string, options: CompileOptions): Promise<Uint8Array> {
  const built = await compile(source, { fileName: "eval.ts", optimize: 3, ...options });
  if (!built.success) throw new Error(built.errors.map(({ message }) => message).join("\n"));
  return built.binary;
}

/** The time of a call in microseconds. */
function warmTimes(call: () => number, { calls, samples, batch }: typeof WARM): number[] {
  for (let i = 0; i < calls; i++) call();
  const times: number[] = [];
  for (let sample = 0; sample < samples; sample++) {
    const start = performance.now();
    for (let i = 0; i < batch; i++) call();
    times.push(((performance.now() - start) * 1000) / batch);
  }
  return times;
}

type Run = (n: number) => number;

function runOfModule(binary: Uint8Array): Run {
  const imports = { [EMBEDDER_CLOCK.module]: { [EMBEDDER_CLOCK.name]: Date.now } };
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), imports);
  return exports.run as Run;
}

const runOfScript = (script: string): Run =>
  vm.runInThisContext(`${script}\n${SCRIPT_GLOBAL}`, { filename: "eval.js" }).run;

/** As `js2 --native` compiles, but with the C `main` that times every native benchmark. */
async function nativeLane(source: string, program: string, answer: number) {
  buildNativeBenchmark(await moduleOf(source, NATIVE), program, { entry: "run", takesNumber: true });
  const once = (options: Parameters<typeof runNativeBenchmark>[1]) => {
    const told = runNativeBenchmark(program, { argument: TURNS, ...options });
    if (Number(told.result) !== answer)
      throw new Error(`the native program answers ${told.result} instead of ${answer}`);
    return told;
  };
  return {
    target: "native",
    coldUs: median(Array.from({ length: COLD_ROUNDS }, () => once({}).us)),
    warmUs: median([...once({ warmup: WARM.calls, samples: WARM.samples, sampleUs: SAMPLE_US }).samplesUs]),
    bytes: statSync(program).size,
  };
}

async function measure({ id, source, linear }: (typeof PROGRAMS)[number], directory: string) {
  const program = { files: { "eval.ts": source }, entry: "eval.ts" };
  const javascript = runOfScript(await programScript(program));
  const answer = javascript(TURNS);
  const warmOf = (call: Run) => {
    if (call(TURNS) !== answer) throw new Error(`${id}: ${call(TURNS)} instead of ${answer}`);
    return median(warmTimes(() => call(TURNS), WARM));
  };
  const modules = [await moduleOf(source, { target: "standalone" }), await moduleOf(source, linear)];
  const { jsUs, wasmUs } = await measureCold(program, modules, { entry: "run", args: [TURNS] }, COLD_ROUNDS);
  const lanes = modules.map((module, index) => ({
    target: ["standalone", "linear"][index],
    coldUs: wasmUs[index],
    warmUs: warmOf(runOfModule(module)),
    bytes: module.length,
  }));
  const native = await nativeLane(source, join(directory, id), answer);
  return { id, source, coldJsUs: jsUs, jsUs: warmOf(javascript), lanes: [...lanes, native] };
}

mkdirSync(join(ROOT, ".tmp"), { recursive: true });
const directory = mkdtempSync(join(ROOT, ".tmp", "eval-"));
try {
  const programs = [];
  for (const program of PROGRAMS) programs.push(await measure(program, directory));
  const environment = { node: process.version, v8: process.versions.v8, cpu: cpus()[0]?.model, cpus: cpus().length };
  const document = { generatedAt: new Date().toISOString(), environment, turns: TURNS, programs };
  writeFileSync(OUTPUT, `${JSON.stringify(document, null, 2)}\n`);
  for (const { id, coldJsUs, jsUs, lanes } of programs) console.log(id, { coldJsUs, jsUs }, lanes);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
