// The rows of the benchmark page: every section as programs of the same shape, whatever file CI publishes for it.
//
// A program is { name, note, source, lanes }. A lane is one way to run it: { label, cold, warm, extra, trend, problem }.
// Speeds are relative to the section's baseline (V8, except in the eval section): 1 is as fast, 2 twice as fast, null not
// measured. A trend is a list of runs [{ time, speed }], oldest first.
import { SERIES } from "./benchmark-speed-data.js";

const speed = (baselineTime, time) => (baselineTime > 0 && time > 0 ? baselineTime / time : null);

const groupBy = (items, key) => {
  const groups = new Map();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};

export function median(values) {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  if (sorted.length === 0) return null;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Rows of benchmark-speed-data.js as programs, each with its builds as lanes. */
function programsOf(rows, details) {
  return [...groupBy(rows, ({ program }) => program)].map(([program, builds]) => ({
    name: program,
    lanes: builds.map(({ build, warm, cold, problem }) => ({ label: build, warm, cold, problem, trend: [] })),
    ...details?.(program, builds),
  }));
}

const fastestFirst = (programs) =>
  [...programs].sort((left, right) => warmest(right) - warmest(left) || left.name.localeCompare(right.name));
const warmest = ({ lanes }) => Math.max(...lanes.map(({ warm }) => warm ?? 0));

const STRATEGIES = { WasmGC: "gc-native", "Linear memory": "linear-memory" };

/** Only runs that name their compile path: the older ones come from another compiler and do not compare. */
function microTrend(history, name, build) {
  const strategy = STRATEGIES[build];
  return history.flatMap(({ timestamp, benchmarks, compilerPaths }) => {
    const times = compilerPaths && benchmarks[name];
    const relative = times && speed(times.js, times[strategy]);
    return relative ? [{ time: Date.parse(timestamp), speed: relative }] : [];
  });
}

const SUITES = { string: "Strings", array: "Arrays", mixed: "Whole algorithms", dom: "Web page (DOM)" };
const SUITE_FILES = { string: "strings", array: "arrays", mixed: "mixed", dom: "dom" };

async function microSource(name) {
  const file = await fetch(`./suites/${SUITE_FILES[name.split("/")[0]]}.ts`);
  const source = await file.text();
  const start = source.indexOf(`name: "${name}"`);
  return /source:\s*`([\s\S]*?)`/.exec(source.slice(start))[1].trim();
}

function micro([latest, history]) {
  const programs = programsOf(SERIES.small.rows(latest), (program, builds) => {
    const id = program.replace(" / ", "/");
    const [suite, name] = id.split("/");
    const lanes = builds.map(({ build, warm, cold, problem }) => {
      return { label: build, warm, cold, problem, trend: microTrend(history, id, build) };
    });
    return { name, suite, lanes, source: () => microSource(id) };
  });
  const groups = groupBy(programs, ({ suite }) => suite);
  return Object.entries(SUITES).map(([suite, title]) => ({ title, programs: fastestFirst(groups.get(suite) ?? []) }));
}

const NPM_CALLS = {
  acorn: "Parses its own source text",
  clsx: "Joins class names",
  cookie: "Reads a cookie header",
  marked: "Renders a piece of Markdown",
  redux: "Creates a store and changes it",
  uuid: "Checks an id",
};
const NPM_LANES = { WasmGC: "standalone", "Linear memory": "linear" };

function npm([rows, history]) {
  const trend = (program, build) =>
    history.runs.flatMap(({ generatedAt, packages }) => {
      const relative = packages[program]?.[NPM_LANES[build]]?.dynamic;
      return relative ? [{ time: Date.parse(generatedAt), speed: relative }] : [];
    });
  const programs = programsOf(SERIES.npm.rows(rows), (program, builds) => ({
    note: NPM_CALLS[program],
    lanes: builds.map(({ build, warm, cold }) => ({ label: build, warm, cold, trend: trend(program, build) })),
  }));
  return [{ programs: fastestFirst(programs) }];
}

const octane = ([data]) => [{ programs: fastestFirst(programsOf(SERIES.octane.rows(data))) }];

/** The part of a program that is timed, without its imports, settings and playground card. */
async function measuredCode(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const scaffolding =
    /^import .*\n|^export const benchmark = \{[\s\S]*?^\};\n|^export function main\(\)[\s\S]*?^\}\n?/gm;
  return (await response.text()).replace(scaffolding, "").trim();
}

const KERNELS = {
  fib: ["fib(30)", "Recursive calls"],
  loop: ["Sum of 1 million integers", "A loop without allocation"],
  array: ["Array of 10,000 numbers", "Fill it, then add it up"],
  string: ["Text of 1,000 pieces", "Append in a loop"],
};

function kernels([cold, warm]) {
  const lane = (rows, id) => {
    const row = rows.find(({ path }) => path.endsWith(`/${id}.ts`));
    return row ? speed(row.jsUs, row.wasmUs) : null;
  };
  const programs = Object.entries(KERNELS).map(([id, [name, note]]) => ({
    name,
    note,
    lanes: [{ label: "WasmGC", cold: lane(cold, id), warm: lane(warm, id), trend: [] }],
    source: () => measuredCode(`../examples/benchmarks/${id}.ts`),
  }));
  return [{ programs: fastestFirst(programs) }];
}

const WASMTIME = {
  fib: ["Fibonacci loop", "Integer addition in a tight loop"],
  "fib-recursive": ["Fibonacci recursion", "The cost of a function call"],
  "array-sum": ["Array fill and sum", "Indexed writes and reads"],
  "string-hash": ["String build and hash", "Append, then read each character"],
};
const RUNTIMES = [
  ["AOT (js2)", "wasmUs", "AOT compiled"],
  ["Interpreter", "javyUs", "Interpreter"],
  ["Engine", "starlingMonkeyUs", "Engine"],
];

function wasmtime([rows, sizes]) {
  const time = (id, scenario) => rows.find((row) => row.name === id && row.scenario === scenario) ?? {};
  const programs = Object.entries(WASMTIME).map(([id, [name, note]]) => ({
    name,
    note,
    lanes: RUNTIMES.map(([label, key, sizeName]) => ({
      label,
      cold: speed(time(id, "cold").jsUs, time(id, "cold")[key]),
      warm: speed(time(id, "warm").jsUs, time(id, "warm")[key]),
      extra: sizes.find((size) => size.path === id && size.name === sizeName)?.label,
    })),
    source: () => measuredCode(`./competitive/programs/${id}.js`),
  }));
  return [{ programs }];
}

const EVAL_LANES = {
  "QuickJS-NG": "QuickJS",
  "Bytecode interpreter": "js2 interpreter",
  "AOT side module": "js2 compiler",
};

/** QuickJS is the baseline here: V8's own eval is not part of this measurement. */
function dynamicCode([{ benchmarks }]) {
  const time = (name, scenario) => benchmarks.find((row) => row.name === name && row.scenario === scenario).value;
  const relative = (name, scenario) => speed(time("QuickJS-NG", scenario), time(name, scenario));
  const programs = Object.entries(EVAL_LANES).map(([name, label]) => ({
    name: label,
    lanes: [
      {
        cold: relative(name, "cold process"),
        warm: relative(name, "hot eval"),
        prepared: relative(name, "hot prepared"),
      },
    ],
  }));
  return [{ programs }];
}

const RESULTS = "./results/";

/** Every section: the files CI publishes, and how they become groups of programs. */
export const SECTIONS = {
  octane: { files: ["octane.json"], groups: octane },
  npm: { files: ["npm-compat-perf.json", "npm-compat-history.json"], groups: npm },
  micro: { files: ["latest.json", "history.json"], groups: micro },
  kernels: {
    files: ["playground-benchmark-sidebar-no-jit.json", "playground-benchmark-sidebar.json"],
    groups: kernels,
  },
  wasmtime: {
    files: ["wasm-host-wasmtime-hot-runtime.json", "wasm-host-wasmtime-module-size-per-test.json"],
    groups: wasmtime,
  },
  eval: { files: ["runtime-eval-engines.json"], groups: dynamicCode },
};

const loaded = new Map();

/** The groups of a section, or null while CI has not published its file. */
export function loadSection(name) {
  if (!loaded.has(name)) loaded.set(name, load(SECTIONS[name]));
  return loaded.get(name);
}

async function load({ files, groups }) {
  const responses = await Promise.all(files.map((file) => fetch(RESULTS + file, { cache: "no-store" })));
  if (responses.some(({ status }) => status === 404)) return null;
  const failed = responses.find(({ ok }) => !ok);
  if (failed) throw new Error(`HTTP ${failed.status}`);
  return groups(await Promise.all(responses.map((response) => response.json())));
}

/** The median program of a section, one lane per build. */
export async function medianLanes(name) {
  const groups = await loadSection(name);
  if (!groups) return null;
  const lanes = groups.flatMap(({ programs }) => programs.flatMap((program) => program.lanes));
  const measured = groupBy(
    lanes.filter(({ warm }) => warm !== null),
    ({ label }) => label,
  );
  return [...measured].map(([label, all]) => ({
    label,
    count: all.length,
    warm: median(all.map(({ warm }) => warm)),
    cold: median(all.map(({ cold }) => cold)),
    trend: medianTrend(all.map(({ trend }) => trend ?? [])),
  }));
}

/** The median program of each run. Runs with fewer than half of the programs are left out. */
function medianTrend(trends) {
  return [...groupBy(trends.flat(), ({ time }) => time)]
    .filter(([, points]) => points.length * 2 >= trends.length)
    .map(([time, points]) => ({ time, speed: median(points.map((point) => point.speed)) }))
    .sort((left, right) => left.time - right.time);
}
