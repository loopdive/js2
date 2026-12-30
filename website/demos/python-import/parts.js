// The parts of this page, which /python/ shows too.
import mainText from "../../playground/programs/python/readings/main.ts?raw";
import readingsText from "../../playground/programs/python/readings/readings.py?raw";
import { Snippet } from "../../playground/snippet.ts";
import { figuresTable, pressesOf, sourcePanes } from "../../public/shared/demo.js";
import { askWorker } from "../../public/shared/measure.js";

const PROGRAM = [
  { title: "main.ts", about: "TypeScript: has the readings and prints the report", text: mainText },
  { title: "readings.py", about: "Python without type annotations: does the statistics", text: readingsText },
];

/** Ways to build the program, which the page can measure. */
const BUILDS = [
  { id: "javascript", title: "JavaScript", about: "no js2, readings.py rewritten in TypeScript" },
  { id: "typescript", title: "js2, TypeScript alone", about: "readings.py rewritten in TypeScript" },
  { id: "python", title: "js2, TypeScript and Python", about: "one .wasm, memory managed by the engine" },
  { id: "linear", title: "The same on linear memory", about: "one .wasm, for engines without garbage collection" },
  { id: "inside", title: "js2, list kept in Python", about: "one .wasm, the loop over the rounds is Python too" },
];

/** Ways to run the Python file with the list kept in Python, measured outside the browser. */
const SOLUTIONS = [
  { id: "inside", title: "js2", about: "compiles Python, with or without type annotations" },
  { id: "waspy", title: "Waspy 1.0", about: "compiles Python with type annotations" },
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

/** Puts the program into `root`, where a visitor can edit and run it. */
export function showProgram(root) {
  const panes = sourcePanes(PROGRAM);
  panes.querySelectorAll("pre").forEach((code, at) => (code.dataset.snippet = PROGRAM[at].title));
  root.append(panes);
  return new Snippet(root);
}

/** Puts the comparison into `root`. `index` is the page's index.json. The answer: how it was measured. */
export function showSolutions(root, index) {
  const { node, source } = figuresTable(SOLUTIONS, index, { id: "cpython", name: "regular Python" });
  root.append(node);
  return source;
}

/** Puts a Python method into `root`, beside what it compiles to. */
export function showMethod(root, index) {
  const [method] = / {4}def spread[\s\S]*?\n(?=\n)/.exec(readingsText);
  const text = method.replace(/^ {4}/gm, "");
  root.append(
    sourcePanes([
      { title: "Python", language: "py", about: "A method of the class Summary", text },
      {
        title: "WebAssembly",
        language: "wat",
        about: "The same method in the module, optimized",
        text: index.function,
      },
    ]),
  );
}

/** Puts the figures of the program into `root`. `button` measures them again here, with the page's `worker`. */
export function showFigures(root, index, { button, status, worker }) {
  const figures = figuresTable(BUILDS, index);
  root.append(figures.node);
  status.textContent = figures.source;
  pressesOf(button)(button, status, async () => {
    const times = {};
    for (const { id, title } of BUILDS) {
      status.textContent = `Measuring: ${title} …`;
      times[id] = await askWorker({ build: id, index }, worker);
    }
    figures.show(times);
    return "Measured in this browser, one run each.";
  });
}
