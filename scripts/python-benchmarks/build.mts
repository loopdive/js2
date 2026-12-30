// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles and times the Python programs beside it for the page /python/ (#10567) and writes the committed
 * website/public/benchmarks/results/python.json. Needs regular Python as `python3.14`, and clang for the
 * native programs. Takes some five minutes, during
 * which nothing else may run.
 *
 *   npx tsx scripts/python-benchmarks/build.mts
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { compileMulti } from "../../src/index.ts";
import { type BuildFile, measureBuilds, scratchFolder, sizeOf } from "../lib/demo-figures.mts";

const CPYTHON = "python3.14";
const TARGETS = ["standalone", "linear"] as const;
const BUILDS = [...TARGETS, "native"] as const;
const LANES = ["cpython", ...BUILDS] as const;
const FOLDER = scratchFolder("python-benchmarks");
const RESULTS = join(import.meta.dirname, "../../website/public/benchmarks/results/python.json");
const TIMING = readFileSync(join(import.meta.dirname, "../python-import/itself.py"), "utf8");

/** `size` is what the program's `run` gets. A module gets it when it runs, so no compiler can calculate the result. */
const PROGRAMS = [
  { id: "mandelbrot", title: "Mandelbrot set", size: 64 },
  { id: "spectral_norm", title: "Spectral norm", size: 60 },
  { id: "nbody", title: "N-body simulation", size: 500 },
  { id: "fibonacci", title: "Recursive Fibonacci", size: 22 },
  { id: "trees", title: "Binary trees", size: 13 },
  { id: "queens", title: "N queens", size: 7 },
  { id: "sieve", title: "Prime sieve", size: 50_000 },
  { id: "sorting", title: "Sorting numbers", size: 5000 },
  { id: "words", title: "Counting words", size: 50 },
];

const pathOf = (file: string): string => join(FOLDER, file);

async function compile(id: string, source: string, target: (typeof TARGETS)[number]): Promise<Uint8Array> {
  const main = `import { run as python } from "./${id}.py";
export function run(size: number): number { return python(size); }`;
  const files = { "main.ts": main, [`${id}.py`]: source };
  const { success, errors, binary } = await compileMulti(files, "main.ts", { target, optimize: 3 });
  if (!success || errors.length > 0) throw new Error(`${id}: ${errors.map(({ message }) => message).join("\n")}`);
  return binary;
}

/** The program for this machine, which gets its size as an argument and prints its result and its time. */
function compileNative(id: string, source: string): string {
  const folder = pathOf(id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "program.py"), source);
  const main = join(folder, "itself.ts");
  copyFileSync(join(import.meta.dirname, "itself.ts"), main);
  const cli = join(import.meta.dirname, "../../src/cli.ts");
  execFileSync("npx", ["tsx", cli, main, "--native", "-O", "--out", folder], { stdio: "ignore" });
  return join(folder, "itself");
}

/** Python's result of one run, which every build has to give too. */
const expected = (source: string, size: number): number =>
  Number(execFileSync(CPYTHON, ["-c", `${source}\nprint(run(${size}))`], { encoding: "utf8" }));

async function makeProgram({ id, size }: (typeof PROGRAMS)[number]): Promise<Record<string, BuildFile>> {
  const source = readFileSync(join(import.meta.dirname, "programs", `${id}.py`), "utf8");
  const rounds = `def measure(rounds):\n    for _round in range(rounds):\n        result = run(${size})\n    return result\n`;
  writeFileSync(pathOf(`${id}.py`), `${source}\n\n${rounds}${TIMING}`);
  const result = expected(source, size);
  const check = (build: string, answer: number): void => {
    if (answer !== result) throw new Error(`${id}, ${build}: ${answer} instead of Python's ${result}`);
  };
  const sizes: Record<string, BuildFile> = {};
  for (const target of TARGETS) {
    const binary = await compile(id, source, target);
    const { instance } = await WebAssembly.instantiate(binary);
    check(target, (instance.exports.run as (size: number) => number)(size));
    const file = `${id}.${target}.wasm`;
    writeFileSync(pathOf(file), binary);
    sizes[target] = sizeOf(file, binary);
  }
  const native = compileNative(id, source);
  check("native", Number(execFileSync(native, [String(size)], { encoding: "utf8" }).split("\n")[0]));
  return { ...sizes, native: sizeOf(id, readFileSync(native)) };
}

const builds = new Map<string, Record<string, BuildFile>>();
for (const program of PROGRAMS) builds.set(program.id, await makeProgram(program));
writeFileSync(pathOf("sizes.json"), JSON.stringify(Object.fromEntries(PROGRAMS.map(({ id, size }) => [id, size]))));

const names = PROGRAMS.flatMap(({ id }) => LANES.map((lane) => `${id}.${lane}`));
const { times, ...measured } = measureBuilds(join(import.meta.dirname, "measure.mjs"), names, FOLDER, CPYTHON);
const python = execFileSync(CPYTHON, ["--version"], { encoding: "utf8" }).trim();
const programs = PROGRAMS.map(({ id, title }) => ({
  id,
  title,
  gzipBytes: Object.fromEntries(BUILDS.map((build) => [build, builds.get(id)![build]!.gzipBytes])),
  times: Object.fromEntries(LANES.map((lane) => [lane, times[`${id}.${lane}`]])),
}));
writeFileSync(
  RESULTS,
  `${JSON.stringify({ ...measured, engine: `${measured.engine}, ${python}`, programs }, null, 2)}\n`,
);
