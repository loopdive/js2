// Prints the times of one build of the page /demos/python-import/ (#9518). A process of its own keeps it cold.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { measureStart } from "../../website/public/shared/measure.js";
import { measureProcess, timesOf } from "../lib/process-times.mjs";

const demo = resolve(import.meta.dirname, "../../website/public/demos/python-import");
const { measureBuild } = await import(join(demo, "builds.js"));

/** `solutions` is the folder that solutions.mts fills. */
const [build, solutions, cpython] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(join(solutions, file)).href);

/** An interpreter with a JavaScript interface, which runs readings.py and measure.py. */
async function startInterpreter(python) {
  python.runPython(readFileSync(join(solutions, "measured.py"), "utf8"));
  return python.globals.get("measure");
}

async function startWaspy(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes);
  return instance.exports.measure;
}

/** A program for WASI, which times itself. */
async function measureProgram(file, ...args) {
  const { WASI } = await import("node:wasi");
  const bytes = readFileSync(join(solutions, file));
  const started = performance.now();
  const wasi = new WASI({ version: "preview1", args: ["python", ...args], preopens: { "/": solutions } });
  const { wasi_snapshot_preview1: system } = wasi.getImportObject();
  let instance;
  let cold;
  let output = "";
  const print = (_file, vectors, count, written) => {
    cold ??= performance.now() - started;
    const memory = new DataView(instance.exports.memory.buffer);
    let size = 0;
    for (let i = 0; i < count; i++) {
      const [start, length] = [memory.getUint32(vectors + 8 * i, true), memory.getUint32(vectors + 8 * i + 4, true)];
      output += Buffer.from(memory.buffer, start, length).toString();
      size += length;
    }
    memory.setUint32(written, size, true);
    return 0;
  };
  const imports = { ...system, fd_write: (file, ...rest) => (file === 1 ? print : system.fd_write)(file, ...rest) };
  ({ instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: imports }));
  wasi.start(instance);
  return timesOf(output, cold);
}

const measureInterpreter = (start) => measureStart(async () => startInterpreter(await start()));

const outsideBrowser = {
  waspy: () => {
    const bytes = readFileSync(join(solutions, "waspy/program.wasm"));
    return measureStart(() => startWaspy(bytes));
  },
  py2wasm: () => measureProgram("py2wasm/whole.wasm"),
  pyodide: () => {
    const folder = join(solutions, "pyodide/package/");
    return measureInterpreter(async () =>
      (await load("pyodide/package/pyodide.mjs")).loadPyodide({ indexURL: folder }),
    );
  },
  componentize: () => measureStart(async () => (await load("componentize/out/app.js")).measure),
  rustpython: () => measureProgram("rustpython/bin/rustpython.wasm", "/whole.py"),
  micropython: () =>
    measureInterpreter(async () => (await load("micropython/package/micropython.mjs")).loadMicroPython()),
  cpython: () => measureProcess(cpython, join(solutions, "whole.py")),
};
const index = JSON.parse(readFileSync(join(demo, "index.json"), "utf8"));
const read = async (file) => readFileSync(join(demo, "builds", file));
const measure = outsideBrowser[build] ?? (() => measureBuild(build, index, read));
console.log(JSON.stringify(await measure()));
