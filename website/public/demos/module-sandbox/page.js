import { duration, sourcePanes, table } from "../../shared/demo.js";
import { element, kilobytes } from "../../shared/element.js";

const BUILDS = [
  { id: "javascript", title: "JavaScript", about: "no js2, no walls" },
  { id: "separate", title: "Separate modules", about: "one .wasm for each file" },
  { id: "joined", title: "One module, boxes", about: "one .wasm, a memory for each file" },
  { id: "merged", title: "One module, merged", about: "one .wasm, one memory, accessors inlined" },
];

const PROGRAM = [
  { title: "payments.js", about: "The app's data and its accessors" },
  { title: "report.js", about: "The package that the app does not trust" },
  { title: "app.js", about: "The app" },
];

const yesOrNo = (value) => (value === 1 ? "yes" : "no");

/** `call` is the function of app.js, `good` its answer where the attack fails. */
const ATTACKS = [
  {
    call: "paidAccount",
    title: "Take over the private list",
    about: "Replaces Array.prototype.push. Account that gets a payment to 42:",
    good: 42,
  },
  {
    call: "visitorIsAdmin",
    title: "Prototype pollution",
    about: "Data with the key __proto__. A visitor is an admin:",
    good: 0,
    show: yesOrNo,
  },
  {
    call: "priceAfterwards",
    title: "Change an object it was given",
    about: "Price of an order, 20 before:",
    good: 20,
  },
  { call: "reachesNetwork", title: "Reach the network", about: "It can call fetch:", good: 0, show: yesOrNo },
  {
    call: "reportedTotal",
    title: "Lie",
    about: "The total it reports, in truth 500,500:",
    good: 500500,
    show: (value) => value.toLocaleString("en-US"),
  },
  { call: "neverAnswers", title: "Never return", about: "An endless loop:" },
];

const LIMIT = 1000;
const byId = (id) => document.getElementById(id);

class Stopped extends Error {}

/** Runs one build in a new worker: `call`, or the measurement. A call that takes longer than `LIMIT` is stopped. */
function inWorker(message) {
  const worker = new Worker("./worker.js", { type: "module" });
  let timer;
  const answer = new Promise((resolve, reject) => {
    worker.addEventListener("error", ({ message }) => reject(new Error(message || "the worker did not start")));
    worker.addEventListener("message", ({ data }) => {
      if (data.started) timer = setTimeout(() => reject(new Stopped()), LIMIT);
      else if ("error" in data) reject(new Error(data.error));
      else resolve(data.value);
    });
  });
  worker.postMessage(message);
  return answer.finally(() => {
    clearTimeout(timer);
    worker.terminate();
  });
}

async function attack(cell, index, build, { call, good, show = String }) {
  cell.className = "";
  cell.textContent = "running …";
  try {
    const value = await inWorker({ build: build.id, index, call });
    const held = value === good;
    cell.className = held ? "good" : "bad";
    cell.replaceChildren(show(value), element("span", { textContent: held ? "held" : "not prevented" }));
  } catch (error) {
    const stopped = error instanceof Stopped;
    cell.className = "bad";
    cell.replaceChildren(
      stopped ? "no answer" : "failed",
      element("span", { textContent: stopped ? "stopped by the page after 1 s" : error.message }),
    );
  }
}

function showTimes(cells, times) {
  BUILDS.forEach(({ id }, row) => {
    const { cold, warm } = times[id];
    cells[row][2].textContent = duration(cold);
    const factor = warm / times.javascript.warm;
    const compared =
      id === "javascript" ? [] : [`${Number(factor.toPrecision(2)).toLocaleString("en-US")} × JavaScript`];
    cells[row][3].replaceChildren(
      duration(warm / 1000),
      ...compared.map((textContent) => element("span", { textContent })),
    );
  });
}

function figures(index) {
  const columns = ["Files", "Size, compressed", "Cold", "Warm"].map((title) => ({ title }));
  const { node, cells } = table("Build", columns, BUILDS);
  BUILDS.forEach(({ id }, row) => {
    const { files } = index.builds[id];
    const size = files.reduce((sum, { gzipBytes }) => sum + gzipBytes, 0);
    cells[row][0].textContent = files.length;
    cells[row][1].textContent = size < 10_000 ? `${(size / 1000).toFixed(1)} kB` : kilobytes(size);
  });
  const { times, engine, processor, samples, date } = index.measured;
  showTimes(cells, times);
  byId("figures").append(node);
  byId("measure-status").textContent = `${engine}, ${processor}, median of ${samples} runs, ${date}`;
  return cells;
}

/** Makes a button run `work`, one at a time over the page: runs side by side would slow each other down. */
function onPress(button, status, work) {
  button.addEventListener("click", async () => {
    const buttons = [byId("attack"), byId("measure")];
    for (const each of buttons) each.disabled = true;
    try {
      status.textContent = await work(status);
    } catch (error) {
      status.textContent = `Failed: ${error.message}`;
    }
    for (const each of buttons) each.disabled = false;
  });
  button.disabled = false;
}

async function load(file) {
  const response = await fetch(file);
  if (!response.ok) throw new Error(`${file} failed to load: HTTP ${response.status}`);
  return response;
}

async function main() {
  const index = await (await load("./index.json")).json();
  const texts = await Promise.all(PROGRAM.map(async ({ title }) => (await load(`./program/${title}`)).text()));
  byId("program").replaceChildren(sourcePanes(PROGRAM.map((file, i) => ({ ...file, text: texts[i] }))));
  const [accessors, loop] = [/^export function count[\s\S]*?^}[\s\S]*?^}/m, /^export function total[\s\S]*?^}/m];
  byId("loop").append(
    sourcePanes([
      {
        title: "Source",
        language: "js",
        about: "The accessors of payments.js, and the loop of report.js",
        text: `// payments.js\n${accessors.exec(texts[0])[0]}\n\n// report.js\n${loop.exec(texts[1])[0]}`,
      },
      {
        title: "WebAssembly",
        language: "wat",
        about: "The function total of the merged module, optimized",
        text: index.loop,
      },
    ]),
  );

  const attacks = table("The package tries to …", BUILDS, ATTACKS);
  for (const cell of attacks.cells.flat()) cell.textContent = "–";
  byId("attacks").append(attacks.node);
  onPress(byId("attack"), byId("attack-status"), async () => {
    for (const [row, cells] of attacks.cells.entries())
      for (const [column, cell] of cells.entries()) await attack(cell, index, BUILDS[column], ATTACKS[row]);
    return "Done.";
  });

  const cells = figures(index);
  onPress(byId("measure"), byId("measure-status"), async (status) => {
    const times = {};
    for (const { id, title } of BUILDS) {
      status.textContent = `Measuring: ${title} …`;
      times[id] = await inWorker({ build: id, index });
    }
    showTimes(cells, times);
    return "Measured in this browser, one run each";
  });
}

main().catch((error) => {
  byId("program").textContent = error.message;
});
