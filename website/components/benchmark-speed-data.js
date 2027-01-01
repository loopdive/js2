// The published benchmark series as one shape: rows of { program, build, warm, cold, problem }.
//
// `warm` and `cold` are speeds relative to the same program as JavaScript in V8: 1 is as fast, 2 twice as fast, null
// not measured. `problem` says why a row has no warm speed. `build` names the target js2 compiled for, sometimes with the
// place it runs in: "Linear memory, Node.js".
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

/** How often `time` fits into `baselineTime`, or null when one of them was not measured. */
export const relative = (baselineTime, time) => (baselineTime > 0 && time > 0 ? baselineTime / time : null);

/** The items of every key, in the order in which the keys first appear. */
export const groupBy = (items, key) => {
  const groups = new Map();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};

const stops = (error) => error && `Does not run yet: ${error}`;

const octaneRows = ({ programs }) =>
  programs.map(({ name, target = "standalone", wasmUs, jsUs, coldWasmUs, coldJsUs, error }) => ({
    program: name,
    build: labelOf(target),
    warm: relative(jsUs, wasmUs),
    cold: relative(coldJsUs, coldWasmUs),
    problem: stops(error),
  }));

/** The rows whose input arrives after the compile. With a fixed input wasm-opt can compute part of the answer. */
const npmRows = (rows) =>
  rows
    .filter(({ inputMode }) => inputMode === "runtime-dynamic")
    .map(({ name, harnessPlacement, wasmUs, jsUs, coldWasmUs, coldJsUs }) => ({
      program: name.split(" · ")[0],
      build: harnessPlacement === "native" ? NATIVE : harnessPlacement === "linear" ? LINEAR : WASMGC,
      warm: relative(jsUs, wasmUs),
      cold: relative(coldJsUs, coldWasmUs),
    }));

/** The build that each strategy of the micro benchmarks measures. */
export const SMALL_PROGRAM_BUILDS = { "gc-native": WASMGC, "linear-memory": LINEAR, native: NATIVE };

function smallProgramRows(rows) {
  const javascript = new Map(rows.filter(({ strategy }) => strategy === "js").map((row) => [row.name, row]));
  return rows
    .filter(({ strategy }) => SMALL_PROGRAM_BUILDS[strategy])
    .map(({ name, strategy, medianMs, coldMs, error }) => ({
      program: name.replace("/", " / "),
      build: SMALL_PROGRAM_BUILDS[strategy],
      warm: relative(javascript.get(name)?.medianMs, medianMs),
      cold: relative(javascript.get(name)?.coldMs, coldMs),
      problem: stops(error),
    }));
}

/** One row per name of a file that holds each scenario as a row of its own; `coldScenario` is the one shown as cold. */
function scenarioRows(rows, coldScenario, describe, time = "wasmUs") {
  const find = (name, scenario) => rows.find((row) => row.name === name && row.scenario === scenario);
  const speed = (row) => (row ? relative(row.jsUs, row[time]) : null);
  return [...new Set(rows.map(({ name }) => name))].map((name) => ({
    ...describe(name),
    warm: speed(find(name, "warm")),
    cold: speed(find(name, coldScenario)),
    problem: stops(find(name, "warm")?.error),
  }));
}

/** The serverless case: always Wasmtime, whatever engine is chosen for the other benchmarks. */
const wasmtimeRows = (rows) =>
  [
    [WASMGC, "wasmUs"],
    [LINEAR, "linearUs"],
  ].flatMap(([build, time]) => scenarioRows(rows, "cold", (program) => ({ program, build, anyEngine: true }), time));

/** (#9235) Every lane but JavaScript itself, which is the scale. */
const acornRows = ({ benchmarks }) =>
  scenarioRows(
    benchmarks.filter(({ name }) => !name.startsWith("JavaScript")),
    "first",
    (build) => ({ program: "Acorn", build }),
  );

const inBytes = (bytes) => (bytes < 1e6 ? `${Math.round(bytes / 1e3)} kB` : `${(bytes / 1e6).toFixed(1)} MB`);

const evalRows = ({ programs }) =>
  programs.flatMap(({ id, coldJsUs, jsUs, lanes }) =>
    lanes.map(({ target, compileMs, coldUs, warmUs, bytes }) => ({
      program: id,
      build: labelOf(target),
      warm: relative(jsUs, warmUs),
      cold: relative(coldJsUs, coldUs),
      compile: compileMs && `${(compileMs / 1e3).toFixed(1)} s`,
      size: inBytes(bytes),
    })),
  );

/** (#10567) Python programs, relative to CPython. */
const pythonRows = ({ programs }) =>
  programs.flatMap(({ title, times: { cpython, ...compiled } }) =>
    Object.entries(compiled).map(([target, { cold, warm }]) => ({
      program: title,
      build: labelOf(target),
      warm: relative(cpython.warm, warm),
      cold: relative(cpython.cold, cold),
    })),
  );

/**
 * Every series: its published file, and how it becomes rows. `baseline` is what the speeds are relative to unless that is
 * JavaScript.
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
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The lanes of the programs that ran in every build, so that their medians compare the same programs. `programs` holds
 * the lanes of each program.
 */
export function comparable(programs) {
  const measured = programs.map((lanes) => lanes.filter(({ warm }) => warm !== null));
  const builds = new Set(measured.flat().map(({ build }) => build));
  return measured.filter((lanes) => lanes.length === builds.size).flat();
}

/** One row per build: the median of the programs that ran. */
export function medians(rows) {
  const measured = rows.filter(({ warm }) => warm !== null);
  return [...groupBy(measured, ({ build }) => build)].map(([build, programs]) => ({
    program: programs.length === 1 ? "One program" : `Median of ${programs.length} programs`,
    build,
    warm: median(programs.map(({ warm }) => warm)),
    cold: median(programs.map(({ cold }) => cold)),
  }));
}
