import { figuresTable, load, pressesOf, sourcePanes } from "../../shared/demo.js";
import { askWorker } from "../../shared/measure.js";
import { printed, startBuild } from "./builds.js";

const BUILDS = [
  { id: "javascript", title: "JavaScript", about: "no js2, readings.py rewritten in TypeScript" },
  { id: "typescript", title: "js2, TypeScript alone", about: "readings.py rewritten in TypeScript" },
  { id: "python", title: "js2, TypeScript and Python", about: "one .wasm, memory managed by the engine" },
  { id: "linear", title: "The same on linear memory", about: "one .wasm, for engines without garbage collection" },
  { id: "inside", title: "js2, list kept in Python", about: "one .wasm, the loop over the rounds is Python too" },
];

/** Ways to run the Python file with the list kept in Python, measured outside the browser. */
const SOLUTIONS = [
  { id: "inside", title: "js2", about: "compiles typed Python" },
  { id: "waspy", title: "Waspy 1.0", about: "compiles typed Python" },
  { id: "py2wasm", title: "py2wasm 2.6", about: "compiles with Nuitka, brings CPython 3.11 along" },
  { id: "pyodide", title: "Pyodide 314", about: "CPython 3.14, interpreted" },
  {
    id: "componentize",
    title: "componentize-py 0.26",
    about: "CPython 3.15 for WASI, interpreted, started beforehand",
  },
  { id: "rustpython", title: "RustPython 0.6", about: "a Python interpreter in Rust" },
  { id: "micropython", title: "MicroPython 1.29", about: "a small Python interpreter" },
  { id: "cpython", title: "Regular Python 3.14", about: "CPython without WebAssembly" },
];

const PROGRAM = [
  { title: "main.ts", about: "TypeScript: collects the readings and prints the report" },
  { title: "readings.py", about: "Python: does the statistics" },
];

const byId = (id) => document.getElementById(id);

/** The numbers of a text, whatever stands between them. */
const numbersIn = (text) => (text.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

async function main() {
  const index = await (await load("./index.json")).json();
  const texts = await Promise.all(PROGRAM.map(async ({ title }) => (await load(`./program/${title}`)).text()));
  byId("program").replaceChildren(sourcePanes(PROGRAM.map((file, i) => ({ ...file, text: texts[i] }))));

  const onPress = pressesOf(byId("run"), byId("measure"));
  onPress(byId("run"), byId("run-status"), async () => {
    const read = async (file) => (await load(`./builds/${file}`)).arrayBuffer();
    const program = await startBuild("python", index, read);
    for (const reading of numbersIn(byId("readings").value)) program.add(reading);
    program.report(byId("width").valueAsNumber);
    byId("output").textContent = printed(program);
    return "";
  });

  const [method] = / {4}def spread[\s\S]*?\n(?=\n)/.exec(texts[1]);
  byId("function").append(
    sourcePanes([
      { title: "Python", language: "py", about: "A method of the class Summary", text: method.replace(/^ {4}/gm, "") },
      {
        title: "WebAssembly",
        language: "wat",
        about: "The same method in the module, optimized",
        text: index.function,
      },
    ]),
  );

  const figures = figuresTable(BUILDS, index);
  byId("figures").append(figures.node);
  byId("measure-status").textContent = figures.source;
  const solutions = figuresTable(SOLUTIONS, index, { id: "cpython", name: "regular Python" });
  byId("solutions").append(solutions.node);
  onPress(byId("measure"), byId("measure-status"), async (status) => {
    const times = {};
    for (const { id, title } of BUILDS) {
      status.textContent = `Measuring: ${title} …`;
      times[id] = await askWorker({ build: id, index });
    }
    figures.show(times);
    return "Measured in this browser, one run each.";
  });
}

main().catch((error) => {
  byId("program").textContent = error.message;
});
