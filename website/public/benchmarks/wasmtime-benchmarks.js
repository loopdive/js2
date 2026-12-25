// The four programs of the Wasmtime section on performance.html: source, cold speed and warm speed. The source shown
// is the file that is compiled and timed (competitive/programs/).
const PROGRAMS = [
  ["fib", "Fibonacci loop", "A tight loop with integer addition."],
  ["fib-recursive", "Fibonacci recursion", "Recursive calls without memoization: the cost of a function call."],
  ["array-sum", "Array fill and sum", "Fills an array with integers, then adds them up: indexed writes and reads."],
  ["string-hash", "String build and hash", "Builds a text piece by piece, then hashes it character by character."],
];
const RESULTS = "./results/wasm-host-wasmtime-hot-runtime.json";

const element = (tag, attributes, ...children) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};

const chart = (benchmark, scenario) =>
  element(
    "div",
    { class: "eval-chart-card" },
    element("perf-benchmark-chart", {
      src: RESULTS,
      benchmark,
      "src-filter": scenario,
      mode: "perf",
      title: `${scenario} speed`,
      "baseline-label": "JS",
    }),
  );

async function showSource(id, block) {
  if (block.textContent) return;
  const response = await fetch(`./competitive/programs/${id}.js`);
  block.textContent = response.ok ? await response.text() : `The source failed to load: HTTP ${response.status}`;
  window.highlightReportCode();
}

const section = ([id, title, description]) => {
  const block = element("pre", { class: "report-code-block" });
  const source = element("details", { class: "eval-methodology" }, element("summary", {}, "Show source"), block);
  source.addEventListener("toggle", () => showSource(id, block));
  const charts = element("div", { class: "eval-chart-pair" }, chart(id, "cold"), chart(id, "warm"));
  return [element("h3", {}, title), element("p", { class: "eval-summary" }, description), charts, source];
};

document.getElementById("wasmtime-programs").append(...PROGRAMS.flatMap(section));
