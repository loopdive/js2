import { cost, duration, figuresTable, load, pressesOf, sourcePanes, table } from "../../shared/demo.js";
import { element } from "../../shared/element.js";

const BUILDS = [
  { id: "javascript", title: "JavaScript", about: "no js2, no walls" },
  { id: "separate", title: "Separate modules", about: "one .wasm for each file" },
  { id: "joined", title: "One module, boxes", about: "one .wasm, a memory for each file" },
  { id: "merged", title: "One module, merged", about: "one .wasm, one memory, accessors inlined" },
];

const PROGRAM = [
  { title: "payments.js", about: "The app's data and its accessors" },
  { title: "report.js", about: "The package that the app does not trust" },
  { title: "report.contract.d.ts", about: "What the app accepts from the package" },
  { title: "app.js", about: "The app" },
];

const yesOrNo = (value) => (value === 1 ? "yes" : "no");
const totalOrRefused = (value) => (value === -1 ? "refused" : value.toLocaleString("en-US"));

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
    call: "reportedHugeTotal",
    title: "Lie",
    about: "Reports 1,000 times the total, in truth 500,500:",
    good: -1,
    show: totalOrRefused,
  },
  {
    call: "reportedTotal",
    title: "Lie a little",
    about: "Reports one more than the total:",
    good: 500500,
    show: totalOrRefused,
  },
  { call: "neverAnswers", title: "Never return", about: "An endless loop:" },
];

/** The loops of accessors/reader.js, one for each kind of accessor. */
const ACCESSORS = [
  { loop: "sumNumbers", title: "Element of a typed array", about: "numberAt(i)" },
  { loop: "sumList", title: "Element of a list", about: "elementAt(i)" },
  { loop: "sumSales", title: "Getter of a class", about: "saleAt(i).amount" },
  { loop: "sumPayments", title: "Getter of a private field", about: "paymentAt(i).amount" },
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

/** The times of every kind of accessor. A loop reads 1,000 amounts: its microseconds are the nanoseconds of a read. */
function accessorsTable({ times }) {
  const columns = [
    { title: "JavaScript, cold" },
    { title: "Merged, cold" },
    { title: "JavaScript, one read" },
    { title: "Merged, one read" },
  ];
  const { node, cells } = table("The package reads", columns.map(cost), ACCESSORS);
  ACCESSORS.forEach(({ loop }, row) => {
    const { javascript, merged } = times[loop];
    const texts = [
      duration(javascript.cold),
      duration(merged.cold),
      `${javascript.warm.toPrecision(2)} ns`,
      `${merged.warm.toPrecision(2)} ns`,
    ];
    texts.forEach((text, column) => {
      cells[row][column].textContent = text;
    });
  });
  return node;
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

  byId("accessors").append(accessorsTable(index.accessors));

  const onPress = pressesOf(byId("attack"), byId("measure"));
  const attacks = table("The package tries to …", BUILDS, ATTACKS);
  for (const cell of attacks.cells.flat()) cell.textContent = "–";
  byId("attacks").append(attacks.node);
  onPress(byId("attack"), byId("attack-status"), async () => {
    for (const [row, cells] of attacks.cells.entries())
      for (const [column, cell] of cells.entries()) await attack(cell, index, BUILDS[column], ATTACKS[row]);
    return "Done.";
  });

  const figures = figuresTable(BUILDS, index);
  byId("figures").append(figures.node);
  byId("measure-status").textContent = figures.source;
  onPress(byId("measure"), byId("measure-status"), async (status) => {
    const times = {};
    for (const { id, title } of BUILDS) {
      status.textContent = `Measuring: ${title} …`;
      times[id] = await inWorker({ build: id, index });
    }
    figures.show(times);
    return "Measured in this browser, one run each";
  });
}

main().catch((error) => {
  byId("program").textContent = error.message;
});
