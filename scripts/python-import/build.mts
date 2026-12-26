// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Makes what the page /demos/python-import/ (#9518) shows, which is committed: the builds, their sizes and times, and a
 * compiled function of the Python file. Loads Pyodide from npm for the comparison, and needs the same version of regular
 * Python as `python3.14`.
 *
 *   npx tsx scripts/python-import/build.mts
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { type CompileOptions, compileMulti } from "../../src/index.ts";
import { ts } from "../../src/ts-api.ts";
import { type BuildFile, measureBuilds, optimizedFunction, scratchFolder, sizeOf } from "../lib/demo-figures.mts";

const PYODIDE_VERSION = "314.0.8";
/** The Python that this Pyodide is. */
const CPYTHON = "python3.14";
/** What a page loads of it before Python runs. */
const PYODIDE_FILES = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"];

const DEMO = resolve(import.meta.dirname, "../../website/public/demos/python-import");
const BUILDS = join(DEMO, "builds");
const INDEX = join(DEMO, "index.json");

const main = readFileSync(join(DEMO, "program/main.ts"), "utf8");
const python = { "main.ts": main, "readings.py": readFileSync(join(DEMO, "program/readings.py"), "utf8") };
/** The loop over the rounds is in Python too, so the list stays there. */
const inside = {
  "main.ts": `import { measure as inPython } from "./readings.py";
export function measure(rounds: number): number { return inPython(rounds); }`,
  "readings.py": `${python["readings.py"]}\n${readFileSync(join(import.meta.dirname, "measure.py"), "utf8")}`,
};
const typescript = {
  "main.ts": main.replace("./readings.py", "./readings.js"),
  "readings.ts": readFileSync(join(import.meta.dirname, "readings.ts"), "utf8"),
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

function loadPyodide(): string {
  const folder = scratchFolder("pyodide");
  execFileSync("npm", ["pack", `pyodide@${PYODIDE_VERSION}`], { cwd: folder, stdio: "ignore" });
  execFileSync("tar", ["xzf", `pyodide-${PYODIDE_VERSION}.tgz`], { cwd: folder });
  return join(folder, "package");
}

mkdirSync(BUILDS, { recursive: true });
const pyodide = loadPyodide();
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
    pyodide: { files: PYODIDE_FILES.map((file) => sizeOf(file, readFileSync(join(pyodide, file)))) },
  },
};
const save = (content: object) => writeFileSync(INDEX, `${JSON.stringify(content, null, 2)}\n`);
save(index);
const cpythonVersion = execFileSync(CPYTHON, ["--version"], { encoding: "utf8" }).trim();
const script = join(import.meta.dirname, "measure.mjs");
const figures = measureBuilds(script, [...Object.keys(index.builds), "cpython"], pyodide, CPYTHON);
const measured = { ...figures, engine: `${figures.engine}, ${cpythonVersion}` };
save({ ...index, measured });
console.log(measured);
