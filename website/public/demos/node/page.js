import { choice, cost, duration, load, pressesOf, sourcePanes, table } from "../../shared/demo.js";
import { element, kilobytes } from "../../shared/element.js";
import { askWorker } from "../../shared/measure.js";

const byId = (id) => document.getElementById(id);

/** The table of each program, by its id. */
const tables = new Map();

/** The program that is shown, with its files as the visitor has changed them. */
let shown;

const download = ([path, bytes]) =>
  element("a", {
    className: "download",
    download: path.split("/").pop(),
    href: URL.createObjectURL(new Blob([bytes])),
    textContent: `Download ${path} (${bytes.length.toLocaleString("en-US")} bytes)`,
  });

/** What `program` costs in Node and as a module, by the figures `measured`. */
function figuresOf({ id, engine, measures, gzipBytes }, node, measured) {
  const rows = [
    { build: "node", title: node, about: "the file above" },
    { build: "js2", title: "js2", about: engine },
  ];
  const { node: content, cells } = table("Run by", [{ title: "Size, compressed" }, ...measures].map(cost), rows);
  const times = measured.times[id];
  rows.forEach(({ build }, row) => {
    cells[row][0].textContent = kilobytes(gzipBytes[build]);
    times[build].forEach((time, index) => {
      const factor = Number((time / times.node[index]).toPrecision(2)).toLocaleString("en-US");
      const compared = build === "node" ? [] : [element("span", { textContent: `${factor} × Node` })];
      cells[row][index + 1].replaceChildren(duration(time), ...compared);
    });
  });
  return content;
}

function clearOutput() {
  byId("output").textContent = "–";
  byId("run-status").textContent = "";
  byId("written").replaceChildren();
}

function show(program) {
  shown = { program, files: { ...program.files } };
  byId("about").textContent = program.about;
  const files = choice(
    Object.keys(program.files),
    (path) => path,
    (path) => {
      shown.path = path;
      byId("input").value = shown.files[path];
    },
  );
  files.press(0);
  byId("files").replaceChildren(...(files.buttons.length > 1 ? files.buttons : []));
  byId("playground").href = `../../playground/?example=node/${program.id}.js`;
  byId("node-output").textContent = program.nodeOutput;
  byId("figures").replaceChildren(tables.get(program.id));
  byId("program").replaceChildren(
    sourcePanes([{ title: `${program.id}.js`, about: `Uses ${program.modules.join(", ")}`, text: program.text }]),
  );
  clearOutput();
}

async function run() {
  const { program, files } = shown;
  const { text, written, time } = await askWorker({ program, files });
  byId("output").textContent = text;
  byId("written").replaceChildren(...written.map(download));
  return `Ran in ${Math.round(time)} ms`;
}

async function main() {
  const { programs, node, measured } = await (await load("./index.json")).json();
  await Promise.all(
    programs.map(async (program) => {
      program.text = await (await load(`./program/${program.id}.js`)).text();
      tables.set(program.id, figuresOf(program, node, measured));
    }),
  );
  byId("node-title").textContent = node;
  const { samples, processor, date } = measured;
  byId("figures-source").textContent = `${processor}, median of ${samples} runs, ${date}`;
  const all = choice(programs, ({ title }) => title, show);
  byId("programs").replaceChildren(...all.buttons);
  const chosen = programs.findIndex(({ id }) => `#${id}` === location.hash);
  all.press(Math.max(chosen, 0));
  byId("input").addEventListener("input", ({ target }) => {
    shown.files[shown.path] = target.value;
  });
  pressesOf(byId("run"), ...all.buttons)(byId("run"), byId("run-status"), run);
}

main().catch((error) => {
  byId("about").textContent = error.message;
});
