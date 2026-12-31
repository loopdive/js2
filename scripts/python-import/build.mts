// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Makes what the page /demos/python-import/ (#9518) shows, which is committed: the builds, their sizes and times, and a
 * compiled function of the Python file. Needs regular Python as `python3.14`, and what `solutions.mts` needs.
 *
 *   npx tsx scripts/python-import/build.mts
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { type CompileOptions, compileMulti } from "../../src/index.ts";
import { ts } from "../../src/ts-api.ts";
import { type BuildFile, measureBuilds, optimizedFunction, sizeOf } from "../lib/demo-figures.mts";
import { makeSolutions, SOLUTIONS } from "./solutions.mts";

const CPYTHON = "python3.14";

/** The page and the playground show and run the same file. */
const READINGS = resolve(import.meta.dirname, "../../website/playground/programs/python/readings/readings.py");
const DEMO = resolve(import.meta.dirname, "../../website/public/demos/python-import");
const BUILDS = join(DEMO, "builds");
const INDEX = join(DEMO, "index.json");

const sourceOf = (file: string): string => readFileSync(join(import.meta.dirname, file), "utf8");
const main = sourceOf("main.ts");
const python = { "main.ts": main, "readings.py": readFileSync(READINGS, "utf8") };
/** The loop over the rounds is in Python too, so the list stays there. */
const inside = {
  "main.ts": `import { measure as inPython } from "./readings.py";
export function measure(rounds: number): number { return inPython(rounds); }`,
  "readings.py": `${python["readings.py"]}\n${sourceOf("measure.py")}`,
};
const typescript = {
  "main.ts": main.replace("./readings.py", "./readings.js"),
  "readings.ts": sourceOf("readings.ts"),
};

async function compile(files: Record<string, string>, options: CompileOptions): Promise<Uint8Array> {
  const { success, errors, binary } = await compileMulti(files, "main.ts", { ir: true, ...options });
  if (!success || errors.length > 0) throw new Error(errors.map(({ message }) => message).join("\n"));
  return binary;
}

function write(file: string, content: Uint8Array | string): BuildFile {
  writeFileSync(join(BUILDS, file), content);
  return sizeOf(file, content);
}

const build = async (file: string, files: Record<string, string>, target: "standalone" | "linear") => ({
  files: [write(file, await compile(files, { target, optimize: 3 }))],
});

const withoutTypes = (text: string): string =>
  ts.transpile(text, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext });

mkdirSync(BUILDS, { recursive: true });
const named = await compile(python, { target: "standalone", preserveDebugNames: true });
const index = {
  function: optimizedFunction(named, "Summary.spread"),
  builds: {
    javascript: {
      files: [
        write("main.js", withoutTypes(typescript["main.ts"])),
        write("readings.js", withoutTypes(typescript["readings.ts"])),
      ],
    },
    typescript: await build("typescript.wasm", typescript, "standalone"),
    python: await build("python.wasm", python, "standalone"),
    linear: await build("python-linear.wasm", python, "linear"),
    inside: await build("python-inside.wasm", inside, "standalone"),
    ...makeSolutions(inside["readings.py"], sourceOf("annotated.py")),
  },
};
const save = (content: object) => writeFileSync(INDEX, `${JSON.stringify(content, null, 2)}\n`);
save(index);
const cpythonVersion = execFileSync(CPYTHON, ["--version"], { encoding: "utf8" }).trim();
const script = join(import.meta.dirname, "measure.mjs");
const figures = measureBuilds(script, [...Object.keys(index.builds), "cpython"], SOLUTIONS, CPYTHON);
const measured = { ...figures, engine: `${figures.engine}, ${cpythonVersion}` };
save({ ...index, measured });
console.log(measured);
