import { figuresTable, load, pressesOf, sourcePanes } from "../../shared/demo.js";
import { element } from "../../shared/element.js";
import { askWorker } from "../../shared/measure.js";
import { startBuild } from "./builds.js";

const BUILDS = [
  { id: "javascript", title: "JavaScript", about: "no js2, the same files as one script" },
  { id: "wasm", title: "js2", about: "one .wasm, memory managed by the engine" },
];

const byId = (id) => document.getElementById(id);
const read = async (file) => (await load(`./builds/${file}`)).arrayBuffer();

/** Buttons of which one is pressed. `choose` gets its item. */
function choice(items, label, choose) {
  const buttons = items.map((item) => element("button", { type: "button", textContent: label(item) }));
  const press = (index) => {
    buttons.forEach((button, each) => button.setAttribute("aria-pressed", each === index));
    choose(items[index]);
  };
  buttons.forEach((button, index) => button.addEventListener("click", () => press(index)));
  return { buttons, press };
}

/** The program that is shown, and its module once it has run. */
let shown;

function show(program) {
  shown = { program };
  const figures = figuresTable(BUILDS, program);
  shown.figures = figures;
  byId("about").textContent = program.about;
  const inputs = choice(
    program.inputs,
    ({ name }) => name,
    ({ text }) => {
      byId("input").value = text;
      byId("output").textContent = "–";
      byId("run-status").textContent = "";
    },
  );
  byId("inputs").replaceChildren(...inputs.buttons);
  inputs.press(0);
  const file = { title: program.source.split("/").pop(), language: "js", about: program.source, text: program.text };
  byId("program").replaceChildren(sourcePanes([file]));
  byId("figures").replaceChildren(figures.node);
  byId("measure-status").textContent = figures.source;
}

async function run() {
  const run = shown;
  const showMore = () => {
    if (run === shown) byId("output").textContent += run.module.take();
  };
  run.module ??= await startBuild(run.program.id, "wasm", read, showMore);
  const started = performance.now();
  const answer = run.module.answer(byId("input").value);
  const time = performance.now() - started;
  byId("output").textContent = answer;
  return `Answered in ${time.toFixed(1)} ms`;
}

async function measure(status) {
  const { program, figures } = shown;
  const times = {};
  for (const { id, title } of BUILDS) {
    status.textContent = `Measuring: ${title} …`;
    times[id] = await askWorker({ program: program.id, build: id, text: program.inputs[0].text });
  }
  figures.show(times);
  return "Measured in this browser, one run each";
}

async function main() {
  const { programs } = await (await load("./index.json")).json();
  const all = choice(programs, ({ title }) => title, show);
  const kinds = Map.groupBy(programs, ({ kind }) => kind);
  byId("programs").replaceChildren(
    ...[...kinds].map(([kind, members]) =>
      element(
        "div",
        {},
        element("p", { className: "facts", textContent: kind }),
        element("div", { className: "actions" }, ...members.map((member) => all.buttons[programs.indexOf(member)])),
      ),
    ),
  );
  all.press(0);

  const onPress = pressesOf(byId("run"), byId("measure"), ...all.buttons);
  onPress(byId("run"), byId("run-status"), run);
  onPress(byId("measure"), byId("measure-status"), measure);
}

main().catch((error) => {
  byId("about").textContent = error.message;
});
