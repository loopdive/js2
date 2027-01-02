// The rows of the benchmark page: every section as programs of the same shape, whatever file CI publishes for it.
//
// A program is { name, note, source, lanes }. A lane is one way to run it: a row of benchmark-speed-data.js, sometimes
// with `size` or `trend`, its runs [{ time, speed }] from the oldest to the newest. Speeds are relative to the section's
// baseline (V8).
import {
  comparable,
  groupBy,
  lanesFor,
  loadResults,
  median,
  medians,
  relative,
  scenarioTimes,
  SERIES,
  SMALL_PROGRAM_BUILDS,
  speedsFrom,
} from "./benchmark-speed-data.js";

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

/** Rows as programs, each with its builds as lanes. */
const programsOf = (rows) => [...groupBy(rows, ({ program }) => program)].map(([name, lanes]) => ({ name, lanes }));

const fastestFirst = (programs) =>
  [...programs].sort((left, right) => warmest(right) - warmest(left) || left.name.localeCompare(right.name));
const warmest = ({ lanes }) => Math.max(...lanes.map(({ warm }) => warm ?? 0));

/** The runs in which a program has a speed. */
const trendOf = (runs, time, speedIn) =>
  runs.flatMap((run) => {
    const speed = speedIn(run);
    return speed ? [{ time: Date.parse(time(run)), speed }] : [];
  });

const STRATEGIES = Object.fromEntries(
  Object.entries(SMALL_PROGRAM_BUILDS).map(([strategy, build]) => [build, strategy]),
);

/**
 * How the speed of one build of a micro benchmark changed. Only runs that name their compiler path count: the older ones
 * measured another compiler. Runs come from different machines, so each is compared with V8 in the same run.
 */
export const microTrend = (history, name, build) =>
  trendOf(
    history.filter(({ compilerPaths }) => compilerPaths?.["gc-native"]),
    ({ timestamp }) => timestamp,
    ({ benchmarks }) => relative(benchmarks[name]?.js, benchmarks[name]?.[STRATEGIES[build]]),
  );

const SUITES = { string: "Strings", array: "Arrays", mixed: "Whole algorithms", dom: "Web page (DOM)" };
const SUITE_FILES = { string: "strings", array: "arrays", mixed: "mixed", dom: "dom" };

/** The source of one program in the text of its suite's file. */
export function suiteProgram(suiteText, name) {
  const start = suiteText.indexOf(`name: "${name}"`);
  return /source:\s*`([\s\S]*?)`/.exec(suiteText.slice(start))[1].trim();
}

function micro([latest, history]) {
  const programs = programsOf(SERIES.small.rows(latest)).map(({ name: program, lanes }) => {
    const [suite, name] = program.split(" / ");
    const id = `${suite}/${name}`;
    return {
      name,
      suite,
      lanes: lanes.map((lane) => ({ ...lane, trend: microTrend(history, id, lane.build) })),
      source: async () => suiteProgram(await fetchText(`./suites/${SUITE_FILES[suite]}.ts`), id),
    };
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
const NPM_LANES = { WasmGC: "standalone", "Linear memory": "linear", Native: "native" };

function npm([rows, { runs }]) {
  const trend = ({ program, build }) =>
    trendOf(
      runs,
      ({ generatedAt }) => generatedAt,
      ({ packages }) => packages[program]?.[NPM_LANES[build]]?.dynamic,
    );
  const programs = programsOf(SERIES.npm.rows(rows)).map(({ name, lanes }) => ({
    name,
    note: NPM_CALLS[name],
    lanes: lanes.map((lane) => ({ ...lane, trend: trend(lane) })),
  }));
  return [{ programs: fastestFirst(programs) }];
}

/** The published file is the last run, and holds the runs before it. */
export function octane([data]) {
  const runs = [...(data.history ?? []), data];
  const speedOf = (name, build) => (run) =>
    SERIES.octane.rows(run).find((row) => row.program === name && row.build === build)?.warm;
  const programs = programsOf(SERIES.octane.rows(data)).map(({ name, lanes }) => ({
    name,
    lanes: lanes.map((lane) => ({
      ...lane,
      trend: trendOf(runs, ({ generatedAt }) => generatedAt, speedOf(name, lane.build)),
    })),
  }));
  return [{ programs: fastestFirst(programs) }];
}

/** The part of a program that is timed, without its imports, settings and playground card. */
export function measuredPart(source) {
  const scaffolding =
    /^import .*\n|^export const benchmark = \{[\s\S]*?^\};\n|^export function main\(\)[\s\S]*?^\}\n?/gm;
  return source.replace(scaffolding, "").trim();
}

const measuredCode = async (url) => measuredPart(await fetchText(url));

const KERNELS = {
  fib: ["fib(30)", "Recursive calls"],
  loop: ["Sum of 1 million integers", "A loop without allocation"],
  array: ["Array of 10,000 numbers", "Fill it, then add it up"],
  string: ["Text of 1,000 pieces", "Append in a loop"],
};

export function kernels([cold, warm]) {
  const lane = (build, key, id) => {
    const rowOf = (rows) => rows.find(({ path }) => path.endsWith(`/${id}.ts`));
    const [first, later] = [rowOf(cold), rowOf(warm)];
    const times = (time) => ({ cold: first?.[time], warm: later?.[time] });
    // With the optimizer off and on are two runs: their times are no steps of one.
    const speeds = { ...speedsFrom(times(`${key}Us`), times("jsUs")), times: undefined };
    return { build, ...speeds, problem: later?.[`${key}Problem`] };
  };
  const programs = Object.entries(KERNELS).map(([id, [name, note]]) => ({
    name,
    note,
    lanes: [lane("WasmGC", "wasm", id), lane("Linear memory", "linear", id)],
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
  ["WasmGC", "wasm", "AOT compiled"],
  ["Linear memory", "linear", "Linear memory"],
  ["Interpreter", "javy", "Interpreter"],
  ["Engine", "starlingMonkey", "Engine"],
];

function wasmtime([rows, sizes]) {
  const rowOf = (id, scenario) => rows.find((row) => row.name === id && row.scenario === scenario);
  const times = (id, lane) => scenarioTimes(rowOf(id, "cold"), rowOf(id, "warm"), lane);
  const programs = Object.entries(WASMTIME).map(([id, [name, note]]) => ({
    name,
    note,
    lanes: RUNTIMES.map(([build, lane, sizeName]) => ({
      build,
      anyEngine: true,
      ...speedsFrom(times(id, lane), times(id, "js")),
      size: sizes.find(({ path, name: runtime }) => path === id && runtime === sizeName)?.label,
    })),
    source: () => measuredCode(`./competitive/programs/${id}.js`),
  }));
  return [{ programs }];
}

/** `compile` stands where compiling the text costs no time while the program runs. */
const EVAL_TEXTS = {
  known: { name: "Text known at compile time", note: "js2 compiles it with the program", compile: "in the build" },
  "run-time": { name: "Text known only at run time: QuickJS", note: "js2 links the interpreter", compile: "none" },
  "side-module": {
    name: "Text known only at run time: side module",
    note: "The host compiles it with js2 and links the module",
  },
};

function evalTexts([data]) {
  const programs = programsOf(SERIES.eval.rows(data)).map(({ name: id, lanes }) => {
    const { compile, ...labels } = EVAL_TEXTS[id];
    return {
      ...labels,
      lanes: lanes.map((lane) => ({ ...lane, compile: lane.compile ?? compile })),
      source: async () => data.programs.find((program) => program.id === id).source.trim(),
    };
  });
  return [{ programs }];
}

export const RESULTS = "./results/";

/** Every section: the files CI publishes, and how they become groups of programs. */
const SECTIONS = {
  acorn: { files: [SERIES.acorn.file], groups: ([data]) => [{ programs: programsOf(SERIES.acorn.rows(data)) }] },
  octane: { files: ["octane.json"], groups: octane },
  npm: { files: ["npm-compat-perf.json", "npm-compat-history.json"], groups: npm },
  "small-programs": { files: ["latest.json", "history.json"], groups: micro },
  kernels: {
    files: ["playground-benchmark-sidebar-no-jit.json", "playground-benchmark-sidebar.json"],
    groups: kernels,
  },
  wasmtime: {
    files: ["wasm-host-wasmtime-hot-runtime.json", "wasm-host-wasmtime-module-size-per-test.json"],
    groups: wasmtime,
  },
  eval: { files: [SERIES.eval.file], groups: evalTexts },
};

const loaded = new Map();

/** The groups of a section, or null while CI has not published its file. */
export function loadSection(name) {
  if (!loaded.has(name)) loaded.set(name, load(SECTIONS[name]));
  return loaded.get(name);
}

async function load({ files, groups }) {
  const results = await Promise.all(files.map((file) => loadResults(RESULTS + file)));
  return results.includes(null) ? null : groups(results);
}

/** The groups with the lanes of one choice (`lanesFor`), without the programs and groups that have none. */
export const groupsFor = (choice, groups) =>
  groups
    .map((group) => ({
      ...group,
      programs: group.programs
        .map((program) => ({ ...program, lanes: lanesFor(choice, program.lanes) }))
        .filter(({ lanes }) => lanes.length > 0),
    }))
    .filter(({ programs }) => programs.length > 0);

/** The median program of a section, one lane per build. */
export async function medianLanes(name, choice) {
  const groups = groupsFor(choice, (await loadSection(name)) ?? []);
  const lanes = comparable(
    groups.flatMap(({ programs }) => programs.map((program) => program.lanes)),
    choice.bars,
  );
  return medians(lanes).map((lane) => ({
    ...lane,
    trend: medianTrend(lanes.filter(({ build }) => build === lane.build).map(({ trend }) => trend ?? [])),
  }));
}

/** The median program of each run. Runs with fewer than half of the programs are left out. */
function medianTrend(trends) {
  return [...groupBy(trends.flat(), ({ time }) => time)]
    .filter(([, points]) => points.length * 2 >= trends.length)
    .map(([time, points]) => ({ time, speed: median(points.map((point) => point.speed)) }))
    .sort((left, right) => left.time - right.time);
}
