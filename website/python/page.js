// The parts of /python/ (#10567) that come from files: the demos, which have pages of their own too, the figures, and the
// results of Python's own test suite.
import { t262BuildHistoryPoints } from "../components/t262-conformance-trend.js";
import { spiralNotebook } from "../demos/notebook/notebook-page.ts";
import { showFigures, showMethod, showProgram, showSolutions } from "../demos/python-import/parts.js";
import { SceneDemo } from "../demos/python-scene/scene-demo.js";
import generateText from "../playground/programs/python/torch-webgpu/generate.py?raw";
import modelText from "../playground/programs/python/torch-webgpu/model.py?raw";
import { Snippet } from "../playground/snippet.ts";
import { duration, load, sourcePanes } from "../public/shared/demo.js";
import { element } from "../public/shared/element.js";

const RESULTS = "../benchmarks/results/";

/** The outcomes of a test module, as scripts/check-cpython.mjs names them, in the groups that the page shows. */
const KINDS = [
  { title: "All cases passed", color: "#4ade80", statuses: ["passed"] },
  { title: "Passed, with some cases skipped", color: "#2f855a", statuses: ["incomplete", "empty"] },
  { title: "Skipped as a whole", color: "#64748b", statuses: ["module-skip"] },
  { title: "With failures", color: "#f87171", statuses: ["failed", "module-error", "runner-error", "timeout"] },
];

const byId = (id) => document.getElementById(id);
const count = (number) => number.toLocaleString("en-US");
const json = async (file) => (await load(file)).json();

/** `node` in the colour of its kind. */
function coloured(node, { color }) {
  node.style.setProperty("--kind", color);
  return node;
}

function moduleItem({ name, total, passed, reason }, kind) {
  const facts = [...(total ? [`${count(passed)} of ${count(total)} cases passed`] : []), ...(reason ? [reason] : [])];
  return coloured(element("li", {}, name, element("span", { textContent: facts.join(". ") })), kind);
}

function testResults({ version, date, commit, modules }) {
  const kinds = KINDS.map((kind) => ({
    ...kind,
    modules: modules.filter(({ status }) => kind.statuses.includes(status)),
  }));
  const bar = element("div", { className: "test-bar", ariaHidden: "true" });
  const legend = element("ul", { className: "test-legend" });
  const list = element("ul");
  for (const kind of kinds) {
    if (kind.modules.length === 0) continue;
    const part = coloured(element("span"), kind);
    part.style.flex = `${kind.modules.length} 0 0`;
    bar.append(part);
    legend.append(coloured(element("li", {}, `${kind.title}: ${count(kind.modules.length)}`), kind));
    list.append(...kind.modules.map((module) => moduleItem(module, kind)));
  }
  return [
    bar,
    legend,
    element(
      "details",
      { className: "test-modules" },
      element("summary", { textContent: `All ${count(modules.length)} test modules` }),
      list,
    ),
    element("p", {
      className: "facts",
      textContent:
        `CPython ${version} in WebAssembly, js2 ${commit}, ${date}. The circle counts test cases, the bar test modules. ` +
        "A skipped module doesn’t say how many cases it has, so regular Python on Linux counted those. It can’t count " +
        `${modules.filter(({ total }) => total === 0).length} modules either, most of them for other systems.`,
    }),
  ];
}

/** The circle of the homepage, for all cases of the suite. */
function showPassRate({ version, cases: { total, passed, failures, errors, unexpectedSuccesses } }) {
  const fail = failures + errors + unexpectedSuccesses;
  const summary = { pass: passed, fail, skip: total - passed - fail, total };
  const captions = { "caption-main": "Python’s own tests", "caption-sub": `CPython ${version}` };
  const donut = element("t262-donut", { style: "--t262-bg: var(--bg)" });
  for (const [name, value] of Object.entries({ ...summary, ...captions })) donut.setAttribute(name, value);
  byId("tests-donut").append(donut);
}

/** The pass rate over time, in the look of the homepage's graph. */
function showHistory(runs) {
  const points = t262BuildHistoryPoints(
    runs,
    ({ passed, total, timestamp }) => ({ pass: passed, total, timestampRaw: timestamp }),
    { anchorAtProjectStart: false },
  );
  const series = JSON.stringify([{ key: "rate", color: "#ffffff", fill: true }]);
  const chart = element("trend-chart");
  for (const [name, value] of Object.entries({
    mode: "step",
    "x-key": "time",
    "labels-key": "label",
    height: 260,
    series,
  }))
    chart.setAttribute(name, value);
  chart.data = points;
  byId("tests-history").append(chart);
}

async function showTests() {
  const [results, runs] = await Promise.all(
    ["cpython-tests.json", "cpython-history.json"].map((file) => json(RESULTS + file)),
  );
  showPassRate(results);
  showHistory(runs);
  byId("tests").append(...testResults(results));
  byId("tests-status").remove();
}

/** What runs a program, as python.json names it, and the title of its bar. */
const RUNNERS = [
  { id: "cpython", title: "CPython" },
  { id: "standalone", title: "js2, WebAssembly" },
  { id: "native", title: "js2, native" },
];
/** Programs with bars. The others follow as figures only. */
const DRAWN = 3;

const factor = (speed) => `${Number(speed.toPrecision(2))}×`;

function timeBar({ id, title }, times) {
  const bar = element("i", { className: id });
  bar.style.width = `${(100 * times[id].warm) / times.cpython.warm}%`;
  return element("li", {}, title, element("b", { textContent: duration(times[id].warm / 1000) }), bar);
}

function speedCard({ title, times, speed }, at) {
  const bars = at < DRAWN ? [element("ul", {}, ...RUNNERS.map((runner) => timeBar(runner, times)))] : [];
  return element(
    "article",
    { className: at < DRAWN ? "drawn" : "" },
    element("strong", { textContent: factor(speed) }),
    element("h3", { textContent: title }),
    ...bars,
  );
}

async function showBenchmarks() {
  const { engine, processor, samples, date, programs } = await json(`${RESULTS}python.json`);
  const source = `${engine}, ${processor}, median of ${samples} runs, ${date}`;
  byId("benchmark-source").textContent = source;
  const compared = programs
    .map((program) => ({ ...program, speed: program.times.cpython.warm / program.times.standalone.warm }))
    .sort((a, b) => b.speed - a.speed);
  byId("speed-cards").append(...compared.map(speedCard));
  byId("speed-source").textContent =
    `Speed of the WebAssembly module (WasmGC) relative to CPython once it is warm. ${source}`;
  const faster = compared.filter(({ speed }) => speed >= 2).length;
  byId("speed-summary").textContent =
    `${faster} of ${compared.length} programs run at least twice as fast as regular Python, the best ` +
    `${Math.round(compared[0].speed)} times as fast.`;
}

const IMPORT_DEMO = "../demos/python-import/";

async function showImportDemo() {
  const index = await json(`${IMPORT_DEMO}index.json`);
  showMethod(byId("method"), index);
  showFigures(byId("figures"), index, {
    button: byId("measure"),
    status: byId("measure-status"),
    worker: `${IMPORT_DEMO}worker.js`,
  });
  byId("solutions-source").textContent = showSolutions(byId("solutions"), index);
}

const image = (src, alt) => element("img", { src, alt, loading: "lazy" });

function showTransformer(root) {
  const panes = sourcePanes([
    { title: "generate.py", about: "Writes letters, on the graphics processor if there is one", text: generateText },
    { title: "model.py", about: "The model, as in the nanoGPT repository", text: modelText },
  ]);
  panes.querySelectorAll("pre").forEach((code, at) => (code.dataset.snippet = ["generate.py", "model.py"][at]));
  root.append(panes);
  return new Snippet(root);
}

const HUGGING_FACE = [
  {
    title: "config.py",
    about: "The configuration of GPT-2",
    text: `from transformers.models.gpt2.configuration_gpt2 import GPT2Config

c = GPT2Config(n_layer=2)
print(c.n_layer, c.hidden_size)`,
    output: "2 768",
  },
  {
    title: "tokens.py",
    about: "The tokenizer of BERT",
    text: `from transformers.models.bert.tokenization_bert_legacy import WordpieceTokenizer

t = WordpieceTokenizer({"un": 0, "##aff": 1, "##able": 2, "[UNK]": 3}, "[UNK]")
print(t.tokenize("unaffable"))`,
    output: "['un', '##aff', '##able']",
  },
];

function showHuggingFace(root) {
  const panes = sourcePanes(HUGGING_FACE);
  HUGGING_FACE.forEach(({ output }, at) =>
    panes.children[at].append(element("div", { className: "snippet-output", textContent: output })),
  );
  root.append(panes);
}

/** Loads a compiler, so it waits until the visitor comes near. */
function showScene(root) {
  const demo = new SceneDemo(root);
  root.querySelector("scene-view").style.backgroundImage = 'url("./swarm.webp")';
  const near = new IntersectionObserver(
    ([{ isIntersecting }]) => {
      if (!isIntersecting) return;
      near.disconnect();
      void demo.start();
    },
    { rootMargin: "200px" },
  );
  near.observe(root);
}

/** Runs `show`, which fills a part of the page, and says in the element `status` if it fails. */
const orSay = (show, status) => show().catch((error) => (byId(status).textContent = error.message));

showProgram(byId("program"));
spiralNotebook(byId("notebook"), [
  image("./spiral.webp", "What the model has learned: three arms of a spiral, each on ground of its colour"),
]);
showTransformer(byId("transformer"));
showHuggingFace(byId("huggingface"));
showScene(byId("scene-demo"));
void orSay(showTests, "tests-status");
void orSay(showBenchmarks, "benchmark-source");
void orSay(showImportDemo, "solutions-source");
