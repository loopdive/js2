// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The section "Code from eval" of the benchmark page: a text known at compile time, and one known only at run time, which
 * QuickJS runs or which the host compiles to a side module (`benchmarks/side-module.ts`). By hand, on an idle machine: `pnpm run refresh:benchmarks:eval`.
 *
 * The other benchmarks compile with `compilePreparedBenchmark`, which links no engine. This one takes the public
 * `compile()`.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

import { build } from "esbuild";

import { type ColdTime, measureCold, measureColdFiles, medianRun } from "../benchmarks/cold/measure.mjs";
import { programScript, SCRIPT_GLOBAL, scriptBytes } from "../benchmarks/cold/script.mjs";
import { sideModuleSource, startWithSideModules } from "../benchmarks/side-module.js";
import { buildNativeBenchmark, NATIVE_COMPILE, runNativeBenchmark } from "../src/benchmarks/native-program.js";
import { compile, type CompileOptions } from "../src/index.js";
import { EMBEDDER_CLOCK } from "../src/shared/contracts/host-time.js";
import { measurementEnvironment } from "./lib/measurement-environment.mjs";

const ROOT = join(import.meta.dirname, "..");
const OUTPUT = join(ROOT, "website/public/benchmarks/results/runtime-eval.json");
/** Handed in with the call, so no optimizer can work out the answer. */
const TURNS = 10_000;
const COLD_ROUNDS = 9;
const WARM = { calls: 300, samples: 15, batch: 50 };

const SAMPLE_US = 20_000;
const NATIVE: CompileOptions = { ...NATIVE_COMPILE, environment: "wasi" };

const loop = (end: string) => `"let h = 0; for (let i = 0; i < ${end}; i++) h = (h * 31 + i) | 0; h"`;
const run = (body: string) => `export function run(n: number): number {\n  return ${body};\n}\n`;
const RUN_TIME_TEXT = loop('" + n + "');

/** LLVM optimizes no module with QuickJS, which has a memory of its own. */
const PROGRAMS: { id: string; source: string; linear: CompileOptions }[] = [
  { id: "known", source: run(`eval(${loop("n")})`), linear: { target: "linear", optimizer: "llvm" } },
  { id: "run-time", source: run(`eval(${RUN_TIME_TEXT})`), linear: { target: "linear" } },
];

/** `prompt` is the program's one way to its host, which compiles the text. */
const SIDE_MODULE_SOURCE = run(`Number(prompt(${RUN_TIME_TEXT}))`);
const SIDE_MODULE_TARGETS = ["standalone", "linear"] as const;
/** As many texts are compiled and the median is told, after one that warms up the compiler. */
const COMPILED_TEXTS = 7;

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

const coldFields = ({ us, steps }: ColdTime) => ({ coldUs: us, coldSteps: steps });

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
    ...coldFields(medianRun(Array.from({ length: COLD_ROUNDS }, () => once({}).steps))),
    warmUs: median([...once({ warmup: WARM.calls, samples: WARM.samples, sampleUs: SAMPLE_US }).samplesUs]),
    bytes: statSync(program).size,
  };
}

/** The host's part as a file for the fresh processes, which compiled its text before. */
async function hostFile(sideModule: string): Promise<string> {
  const outfile = `${sideModule}.mjs`;
  const contents = `import { readFileSync } from "node:fs";
import { startWithSideModules } from "./benchmarks/side-module.ts";
const compiled = readFileSync(${JSON.stringify(sideModule)});
export const startOnPage = (module) => startWithSideModules(module, () => new WebAssembly.Module(compiled));`;
  await build({ stdin: { contents, resolveDir: ROOT }, bundle: true, format: "esm", platform: "node", outfile });
  return outfile;
}

/** Compiles without optimizers: they take longer than such a text runs. */
async function sideModuleLane(target: (typeof SIDE_MODULE_TARGETS)[number], text: string, directory: string) {
  const program = await moduleOf(SIDE_MODULE_SOURCE, { target, platform: "web" });
  const compileText = (each: string) => moduleOf(sideModuleSource(each), { target, optimize: undefined });
  await compileText("1");
  const times: number[] = [];
  for (let i = 0; i < COMPILED_TEXTS; i++) {
    const start = performance.now();
    // Another text each time, so that nothing can be kept from the one before.
    await compileText(text.replace("31", String(33 + i)));
    times.push(performance.now() - start);
  }
  const sideModule = await compileText(text);
  const [file, sideFile] = [join(directory, `${target}.wasm`), join(directory, `${target}-side.wasm`)];
  writeFileSync(file, program);
  writeFileSync(sideFile, sideModule);
  const call = { entry: "run", args: [TURNS], page: await hostFile(sideFile) };
  const [cold] = await measureColdFiles([{ kind: "wasm", file }], call, COLD_ROUNDS);
  const { exports } = startWithSideModules(
    new WebAssembly.Module(program as BufferSource),
    () => new WebAssembly.Module(sideModule as BufferSource),
  );
  const warmUs = warmTime(exports.run as Run, Number(new Function(`return eval(${JSON.stringify(text)})`)()));
  return { target, compileMs: median(times), ...coldFields(cold), warmUs, bytes: program.length + sideModule.length };
}

function warmTime(call: Run, answer: number): number {
  const result = call(TURNS);
  if (result !== answer) throw new Error(`${result} instead of ${answer}`);
  return median(warmTimes(() => call(TURNS), WARM));
}

async function measure({ id, source, linear }: (typeof PROGRAMS)[number], directory: string) {
  const program = { files: { "eval.ts": source }, entry: "eval.ts" };
  const javascript = runOfScript(await programScript(program));
  const answer = javascript(TURNS);
  const modules = [await moduleOf(source, { target: "standalone" }), await moduleOf(source, linear)];
  const { js, builds } = await measureCold(program, modules, { entry: "run", args: [TURNS] }, COLD_ROUNDS);
  const lanes = modules.map((module, index) => ({
    target: ["standalone", "linear"][index],
    ...coldFields(builds[index]),
    warmUs: warmTime(runOfModule(module), answer),
    bytes: module.length,
  }));
  const native = await nativeLane(source, join(directory, id), answer);
  return {
    id,
    source,
    coldJsUs: js.us,
    coldJsSteps: js.steps,
    jsBytes: await scriptBytes(program),
    jsUs: warmTime(javascript, answer),
    lanes: [...lanes, native],
  };
}

mkdirSync(join(ROOT, ".tmp"), { recursive: true });
const directory = mkdtempSync(join(ROOT, ".tmp", "eval-"));
try {
  const programs = [];
  for (const program of PROGRAMS) programs.push(await measure(program, directory));
  const text = new Function("n", `return ${RUN_TIME_TEXT}`)(TURNS) as string;
  const sideModules = [];
  for (const target of SIDE_MODULE_TARGETS) sideModules.push(await sideModuleLane(target, text, directory));
  // The same JavaScript as for QuickJS: V8 runs the text by `eval` in both.
  programs.push({ ...programs.at(-1)!, id: "side-module", source: SIDE_MODULE_SOURCE, lanes: sideModules });
  const document = {
    generatedAt: new Date().toISOString(),
    environment: measurementEnvironment(),
    turns: TURNS,
    programs,
  };
  writeFileSync(OUTPUT, `${JSON.stringify(document, null, 2)}\n`);
  for (const { id, coldJsUs, jsUs, lanes } of programs) console.log(id, { coldJsUs, jsUs }, lanes);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
