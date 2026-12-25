import { figuresTable, load, pressesOf, sourcePanes } from "../../shared/demo.js";
import { printed, startBuild } from "./builds.js";

const BUILDS = [
  { id: "javascript", title: "JavaScript", about: "no js2, readings.py rewritten in TypeScript" },
  { id: "typescript", title: "js2, TypeScript alone", about: "readings.py rewritten in TypeScript" },
  { id: "python", title: "js2, TypeScript and Python", about: "one .wasm, memory managed by the engine" },
  { id: "linear", title: "The same on linear memory", about: "one .wasm, for engines without garbage collection" },
  { id: "inside", title: "js2, list kept in Python", about: "one .wasm, the loop over the rounds is Python too" },
  { id: "pyodide", title: "Pyodide, list kept in Python", about: "all of CPython in WebAssembly, measured in Node" },
];

const PROGRAM = [
  { title: "main.ts", about: "TypeScript: collects the readings and prints the report" },
  { title: "readings.py", about: "Python: does the statistics" },
];

const byId = (id) => document.getElementById(id);

/** The numbers of a text, whatever stands between them. */
const numbersIn = (text) => (text.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

function measureInWorker(build, index) {
  const worker = new Worker("./worker.js", { type: "module" });
  const answer = new Promise((resolve, reject) => {
    worker.addEventListener("error", ({ message }) => reject(new Error(message || "the worker did not start")));
    worker.addEventListener("message", ({ data }) =>
      "error" in data ? reject(new Error(data.error)) : resolve(data.value),
    );
  });
  worker.postMessage({ build, index });
  return answer.finally(() => worker.terminate());
}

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
  onPress(byId("measure"), byId("measure-status"), async (status) => {
    const times = {};
    for (const { id, title } of BUILDS.filter(({ id }) => id !== "pyodide")) {
      status.textContent = `Measuring: ${title} …`;
      times[id] = await measureInWorker(id, index);
    }
    figures.show(times);
    return "Measured in this browser, one run each. Pyodide's times are still those from Node.";
  });
}

main().catch((error) => {
  byId("program").textContent = error.message;
});
