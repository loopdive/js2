// Prints the times of one build of the page /demos/python-import/ (#9518). A process of its own keeps it cold.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";

import { measureStart } from "../../website/public/shared/measure.js";

const demo = resolve(import.meta.dirname, "../../website/public/demos/python-import");
const { measureBuild } = await import(join(demo, "builds.js"));

const pythonFiles = [join(demo, "program/readings.py"), join(import.meta.dirname, "measure.py")];

async function startPyodide(folder) {
  const { loadPyodide } = await import(pathToFileURL(join(folder, "pyodide.mjs")).href);
  const python = await loadPyodide({ indexURL: `${folder}/` });
  python.runPython(pythonFiles.map((file) => readFileSync(file, "utf8")).join("\n"));
  return python.globals.get("measure");
}

/** Its cold time includes the start of the interpreter, as Pyodide's does. */
async function measureCPython(command) {
  const started = performance.now();
  const script = join(import.meta.dirname, "measure-cpython.py");
  const { stdout } = spawn(command, [script, ...pythonFiles], { stdio: ["ignore", "pipe", "inherit"] });
  await once(stdout, "readable");
  const cold = performance.now() - started;
  const [, warm] = (await text(stdout)).split("\n").map(Number);
  return { cold, warm };
}

const [build, pyodide, cpython] = process.argv.slice(2);
const index = JSON.parse(readFileSync(join(demo, "index.json"), "utf8"));
const read = async (file) => readFileSync(join(demo, "builds", file));
const outsideBrowser = {
  pyodide: () => measureStart(() => startPyodide(pyodide)),
  cpython: () => measureCPython(cpython),
};
const measure = outsideBrowser[build] ?? (() => measureBuild(build, index, read));
console.log(JSON.stringify(await measure()));
