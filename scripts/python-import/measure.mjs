// Prints the times of one build of the page /demos/python-import/ (#9518). A process of its own keeps it cold.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { measureStart } from "../../website/public/shared/measure.js";

const demo = resolve(import.meta.dirname, "../../website/public/demos/python-import");
const { measureBuild } = await import(join(demo, "builds.js"));

async function startPyodide(folder) {
  const { loadPyodide } = await import(pathToFileURL(join(folder, "pyodide.mjs")).href);
  const python = await loadPyodide({ indexURL: `${folder}/` });
  const files = [join(demo, "program/readings.py"), join(import.meta.dirname, "measure.py")];
  python.runPython(files.map((file) => readFileSync(file, "utf8")).join("\n"));
  return python.globals.get("measure");
}

const [build, pyodide] = process.argv.slice(2);
const index = JSON.parse(readFileSync(join(demo, "index.json"), "utf8"));
const read = async (file) => readFileSync(join(demo, "builds", file));
const times = build === "pyodide" ? measureStart(() => startPyodide(pyodide)) : measureBuild(build, index, read);
console.log(JSON.stringify(await times));
