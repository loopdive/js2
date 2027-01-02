// The published benchmark series as one shape: rows of
// { program, build, warm, cold, first, baselineCold, times, bytes, problem, error }.
//
// `warm` and `cold` are speeds relative to the same program as JavaScript in V8 in the same state: 1 is as fast, 2 twice as
// fast, null not measured. `first` and `baselineCold` are the first runs of the program and of V8, both relative to V8's
// speed after many runs. `times` are the times behind them (`speedsFrom`), and `bytes` the sizes of both programs.
// `problem` says why a row has no warm speed, and `error` is the message behind it. `build` names the target js2
// compiled for, sometimes with the place it runs in: "Linear memory, Node.js".
import "./t262-view-state.js";

/** (#10056) What js2 compiles to, under the names of the conformance pages. */
export const { BACKENDS: TARGETS, ALL } = globalThis.t262ViewState;

/** (#10425) Where WebAssembly runs: everywhere, unless the address names one. `place` is its name in a build. */
export const ENGINES = {
  [ALL]: { label: "Both" },
  v8: { label: "V8", place: "Node.js" },
  wasmtime: { label: "Wasmtime", place: "Wasmtime" },
};

export function engineIn(href) {
  const engine = new URL(href).searchParams.get("engine");
  return Object.hasOwn(ENGINES, engine ?? "") ? engine : ALL;
}

/** The absolute address `href` with another engine. */
export function withEngine(href, engine) {
  const url = new URL(href);
  if (engine === ALL) url.searchParams.delete("engine");
  else url.searchParams.set("engine", engine);
  return url.href;
}

/** The label of the target that `target` names in a results file. */
const labelOf = (target) => Object.values(TARGETS).find((candidate) => candidate.target === target).label;

const [WASMGC, LINEAR, NATIVE] = ["standalone", "linear", "native"].map(labelOf);

/** The key of a lane's target; undefined for what js2 did not compile. */
const targetOf = ({ build = "" }) =>
  Object.keys(TARGETS).find((target) => TARGETS[target].label === build.split(", ")[0]);

/** The engine that runs a lane, as a key of `ENGINES`. A native program has none. */
export function engineOf(lane) {
  if (targetOf(lane) === "native") return null;
  return lane.anyEngine || (lane.build ?? "").split(", ")[1] === ENGINES.wasmtime.place ? "wasmtime" : "v8";
}

/**
 * Whether a build is one of a choice, `{ target, engine }`: of every target or one of them, and for WebAssembly in every
 * engine or one of them. A lane with `anyEngine` runs in the engine its section is about.
 */
function isChosen({ target, engine }, lane) {
  const own = targetOf(lane);
  if (!own || (target !== ALL && own !== target)) return false;
  const place = lane.build.split(", ")[1] ?? ENGINES.v8.place;
  return own === "native" || engine === ALL || lane.anyEngine === true || place === ENGINES[engine].place;
}

/**
 * The lanes to show for a choice. What js2 did not compile stays beside them as the comparison, but not alone. Lanes
 * without any js2 target do not depend on the choice.
 */
export function lanesFor(choice, lanes) {
  if (!lanes.some(targetOf)) return lanes;
  const compiled = lanes.filter((lane) => isChosen(choice, lane));
  return compiled.length > 0 ? lanes.filter((lane) => !targetOf(lane) || compiled.includes(lane)) : [];
}

/** What a choice asks for and `lanes` lack, as a sentence, or null. Of all targets, it is those measured elsewhere only. */
export function missingFrom(choice, lanes) {
  const measured = new Set(lanes.map(targetOf).filter(Boolean));
  const chosen = new Set(lanes.filter((lane) => isChosen(choice, lane)).map(targetOf));
  const wanted = choice.target === ALL || measured.size === 0 ? [...measured] : [choice.target];
  const missing = wanted.filter((target) => !chosen.has(target)).map((target) => TARGETS[target].label);
  if (missing.length === 0) return null;
  const elsewhere = choice.engine === ALL || choice.target === "native" ? "" : ` in ${ENGINES[choice.engine].label}`;
  return `Not measured for ${missing.join(" and ")}${elsewhere}.`;
}

const BYTE_UNITS = [
  [1e6, "MB"],
  [1e3, "kB"],
];

/** At most seven characters. */
export function inBytes(bytes) {
  const [size, unit] = BYTE_UNITS.find(([size]) => bytes >= size * 0.9995) ?? [1, "B"];
  const value = bytes / size;
  return `${value.toFixed(size > 1 && value < 9.95 ? 1 : 0)} ${unit}`;
}

/** How often `time` fits into `baselineTime`, or null when one of them was not measured. */
export const relative = (baselineTime, time) => (baselineTime > 0 && time > 0 ? baselineTime / time : null);

/**
 * The speeds of a program from what was measured of it and of the baseline, each `{ cold, warm, steps, bytes }`: the whole
 * first run, a call after many and what the first run consists of, in microseconds, and the size, where they are known.
 */
export const speedsFrom = ({ bytes: own, ...times }, { bytes, ...baseline }) => ({
  warm: relative(baseline.warm, times.warm),
  cold: relative(baseline.cold, times.cold),
  first: relative(baseline.warm, times.cold),
  baselineCold: relative(baseline.warm, baseline.cold),
  times: { own: times, baseline },
  bytes: { own, baseline: bytes },
});

/**
 * (#11078) The steps of a program in their order: `startup` loads it, `init` runs its top-level code, `cold` is the first
 * call and `warm` one after many. `first` stands for the first three where they were not measured apart.
 */
const STEPS = ["startup", "init", "first", "cold", "warm"];

/** The steps that took a program time, as `[step, time]`, or null where a part of the whole was not measured. */
export function stepsOf({ cold, warm, steps = { first: cold } } = {}) {
  if (!(cold > 0 && warm > 0)) return null;
  const times = { ...steps, warm };
  // A native program, or one whose machine code is kept, has nothing to load.
  return STEPS.flatMap((step) => (times[step] > 0 ? [[step, times[step]]] : []));
}

/** The whole of `parts`, each `[name, amount]`. */
export const sumOf = (parts) => parts.reduce((total, [, amount]) => total + amount, 0);

/** The whole time of a program, or null. */
export function totalOf(times) {
  const steps = stepsOf(times);
  return steps && sumOf(steps);
}

/** The names of tools with their versions, from what a results file says (scripts/lib/measurement-environment.mjs). */
export const nodeTool = ({ node, v8 }) =>
  node && `Node.js ${node.replace(/^v/, "")}${v8 ? ` (V8 ${v8.split("-")[0]})` : ""}`;
export const wasmtimeTool = ({ wasmtime }) => `Wasmtime ${/\d[\d.]*/.exec(wasmtime)[0]}`;

const loaded = new Map();

/** A results file that CI publishes, or null while it has not. Several charts of a page read the same files. */
export function loadResults(url) {
  if (!loaded.has(url)) loaded.set(url, fetchResults(url));
  return loaded.get(url);
}

async function fetchResults(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/**
 * (#11082) The engines that run the programs, by their name in `ENGINES`: `{ v8: { tool, bytes } }`, or none while the
 * manifest of the published results has no sizes. An engine counts with its whole executable.
 */
export async function loadEngines() {
  const manifest = new URL("../benchmarks/results/benchmark-manifest.json", import.meta.url).href;
  const { engineBytes = {}, toolVersions } = (await loadResults(manifest).catch(() => null)) ?? {};
  const tools = { v8: () => nodeTool(toolVersions), wasmtime: () => wasmtimeTool(toolVersions) };
  return Object.fromEntries(
    Object.entries(engineBytes).map(([engine, bytes]) => [engine, { tool: tools[engine](), bytes }]),
  );
}

/** The items of every key, in the order in which the keys first appear. */
export const groupBy = (items, key) => {
  const groups = new Map();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};

/** Why a program has no speed. The pages keep the message closed (benchmark-problem.js). */
const stops = (error) => error && { problem: "Does not run yet", error };

/**
 * The speeds of a row with the times of both programs. The published times are those of one run, and the first call can do
 * `firstRuns` of them; the steps are of the whole call, so the other times become those of as many runs.
 */
const pairedSpeeds = ({ firstRuns = 1, ...row }) => {
  const measured = (cold, warm, steps, bytes) => ({ cold: cold * firstRuns, warm: warm * firstRuns, steps, bytes });
  return speedsFrom(
    measured(row.coldWasmUs, row.wasmUs, row.coldWasmSteps, row.wasmBytes),
    measured(row.coldJsUs, row.jsUs, row.coldJsSteps, row.jsBytes),
  );
};

const octaneRows = ({ programs }) =>
  programs.map(({ name, target = "standalone", error, withoutLlvm, ...row }) => ({
    program: name,
    build: labelOf(target),
    withoutLlvm,
    ...pairedSpeeds(row),
    ...stops(error),
  }));

/** The rows whose input arrives after the compile. With a fixed input wasm-opt can compute part of the answer. */
const npmRows = (rows) =>
  rows
    .filter(({ inputMode }) => inputMode === "runtime-dynamic")
    .map(({ name, harnessPlacement, ...row }) => ({
      program: name.split(" · ")[0],
      build: harnessPlacement === "native" ? NATIVE : harnessPlacement === "linear" ? LINEAR : WASMGC,
      ...pairedSpeeds(row),
    }));

/** The build that each strategy of the micro benchmarks measures. */
export const SMALL_PROGRAM_BUILDS = { "gc-native": WASMGC, "linear-memory": LINEAR, native: NATIVE };

function smallProgramRows(rows) {
  const times = ({ coldMs, medianMs, coldSteps, binarySize }) => ({
    cold: coldMs * 1e3,
    warm: medianMs * 1e3,
    steps: coldSteps,
    bytes: binarySize,
  });
  const javascript = new Map(rows.filter(({ strategy }) => strategy === "js").map((row) => [row.name, times(row)]));
  return rows
    .filter(({ strategy }) => SMALL_PROGRAM_BUILDS[strategy])
    .map((row) => ({
      program: row.name.replace("/", " / "),
      build: SMALL_PROGRAM_BUILDS[row.strategy],
      ...speedsFrom(times(row), javascript.get(row.name) ?? {}),
      ...stops(row.error),
    }));
}

/** The times and the size of one lane, such as "wasm" or "js", in the rows of both scenarios. */
export const scenarioTimes = (cold, warm, lane) => ({
  cold: cold?.[`${lane}Us`],
  warm: warm?.[`${lane}Us`],
  steps: cold?.[`${lane}Steps`],
  bytes: cold?.[`${lane}Bytes`],
});

/** One row per name of a file that holds each scenario as a row of its own; `coldScenario` is the one shown as cold. */
function scenarioRows(rows, coldScenario, describe, lane = "wasm") {
  const find = (name, scenario) => rows.find((row) => row.name === name && row.scenario === scenario);
  return [...new Set(rows.map(({ name }) => name))].map((name) => {
    const [cold, warm] = [find(name, coldScenario), find(name, "warm")];
    return {
      ...describe(name),
      ...speedsFrom(scenarioTimes(cold, warm, lane), scenarioTimes(cold, warm, "js")),
      ...stops(warm?.error),
    };
  });
}

/** The serverless case: always Wasmtime, whatever engine is chosen for the other benchmarks. */
const wasmtimeRows = (rows) =>
  [
    [WASMGC, "wasm"],
    [LINEAR, "linear"],
  ].flatMap(([build, lane]) => scenarioRows(rows, "cold", (program) => ({ program, build, anyEngine: true }), lane));

/** (#9235) Every lane but JavaScript itself, which is the scale. */
const acornRows = ({ benchmarks }) =>
  scenarioRows(
    benchmarks.filter(({ name }) => !name.startsWith("JavaScript")),
    "first",
    (build) => ({ program: "Acorn", build }),
  );

const evalRows = ({ programs }) =>
  programs.flatMap(({ id, coldJsUs, coldJsSteps, jsUs, jsBytes, lanes }) =>
    lanes.map(({ target, compileMs, coldUs, coldSteps, warmUs, bytes }) => ({
      program: id,
      build: labelOf(target),
      ...speedsFrom(
        { cold: coldUs, warm: warmUs, steps: coldSteps, bytes },
        { cold: coldJsUs, warm: jsUs, steps: coldJsSteps, bytes: jsBytes },
      ),
      compile: compileMs && `${(compileMs / 1e3).toFixed(1)} s`,
    })),
  );

/** (#10567) Python programs, relative to CPython. */
function pythonRows({ programs }) {
  // The file has first runs in milliseconds and later ones in microseconds.
  const times = ({ cold, warm }) => ({ cold: cold * 1e3, warm });
  return programs.flatMap(({ title, times: { cpython, ...compiled } }) =>
    Object.entries(compiled).map(([target, measured]) => ({
      program: title,
      build: labelOf(target),
      ...speedsFrom(times(measured), times(cpython)),
    })),
  );
}

/**
 * Every series: its published file, and how it becomes rows. `baseline` is what the speeds are relative to unless that is
 * V8.
 */
export const SERIES = {
  acorn: { file: "acorn-benchmark.json", rows: acornRows },
  octane: { file: "octane.json", rows: octaneRows },
  npm: { file: "npm-compat-perf.json", rows: npmRows },
  small: { file: "latest.json", rows: smallProgramRows },
  eval: { file: "runtime-eval.json", rows: evalRows },
  wasmtime: { file: "wasm-host-wasmtime-hot-runtime.json", rows: wasmtimeRows },
  python: { file: "python.json", rows: pythonRows, baseline: "CPython" },
};

/** A program is near V8 when it reaches at least a third of its speed, warm. */
const NEAR_V8 = 1 / 3;

const fastest = (rows) => Math.max(...rows.map(({ warm }) => warm ?? 0));

/** The programs that a build brings near V8, fastest first, each with all its builds. */
export function nearV8(rows) {
  return [...groupBy(rows, ({ program }) => program).values()]
    .filter((builds) => fastest(builds) >= NEAR_V8)
    .sort((left, right) => fastest(right) - fastest(left))
    .flat();
}

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** What a lane needs for the bars to show it in a median: a warm speed, or the whole times of the program and of V8. */
const COMPLETE = {
  speed: ({ warm }) => warm !== null,
  runtime: ({ times }) => totalOf(times?.own) > 0 && totalOf(times?.baseline) > 0,
};

/**
 * The lanes of the programs that ran in every build, so that their medians compare the same programs. `programs` holds
 * the lanes of each program.
 */
export function comparable(programs, bars = "speed") {
  const measured = programs.map((lanes) => lanes.filter(COMPLETE[bars]));
  const builds = new Set(measured.flat().map(({ build }) => build));
  return measured.filter((lanes) => lanes.length === builds.size).flat();
}

const scaled = ({ cold, warm, steps }, unit) => ({
  cold: cold / unit,
  warm: warm / unit,
  steps: steps && Object.fromEntries(Object.entries(steps).map(([step, time]) => [step, time / unit])),
});

/**
 * The times of the program in the middle, as shares of the baseline's whole time: programs take microseconds or seconds, and
 * medians of each step would not add up to a whole.
 */
function medianTimes(rows) {
  const wholes = rows
    .filter(COMPLETE.runtime)
    .map(({ times }) => ({ times, own: totalOf(times.own), baseline: totalOf(times.baseline) }))
    .sort((left, right) => left.own / left.baseline - right.own / right.baseline);
  if (wholes.length === 0) return undefined;
  const { times, baseline } = wholes[wholes.length >> 1];
  return { own: scaled(times.own, baseline), baseline: scaled(times.baseline, baseline), relative: true };
}

/** The median sizes. Unlike times they can be compared as they are, and the engine beside them is the same for all. */
const medianBytes = (rows) =>
  Object.fromEntries(["own", "baseline"].map((which) => [which, median(rows.map(({ bytes }) => bytes?.[which]))]));

/** The median speeds. V8's first run is placed as far from the program's as `cold`, the figure beside the bar, says. */
function medianSpeeds(rows) {
  const [warm, cold, first] = ["warm", "cold", "first"].map((speed) => median(rows.map((row) => row[speed])));
  return { warm, cold, first, baselineCold: relative(first, cold) };
}

/** One row per build: the median of the programs that ran. */
export function medians(rows) {
  const measured = rows.filter(({ warm }) => warm !== null);
  return [...groupBy(measured, ({ build }) => build)].map(([build, programs]) => ({
    program: programs.length === 1 ? "One program" : `Median of ${programs.length} programs`,
    build,
    ...medianSpeeds(programs),
    times: medianTimes(programs),
    bytes: medianBytes(programs),
    anyEngine: programs[0].anyEngine,
  }));
}
