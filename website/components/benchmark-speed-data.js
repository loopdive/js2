// The published benchmark series as one shape: rows of { program, build, warm, cold, problem }.
//
// `warm` and `cold` are speeds relative to the same program as JavaScript in V8: 1 is as fast, 2 twice as fast, null
// not measured. `problem` says why a row has no warm speed. `build` names the js2 build where a series has more than one.

const relative = (jsTime, wasmTime) => (jsTime > 0 && wasmTime > 0 ? jsTime / wasmTime : null);

const stops = (error) => error && `Does not run yet: ${error}`;

const octaneRows = ({ programs }) =>
  programs.map(({ name, wasmUs, jsUs, coldWasmUs, coldJsUs, error }) => ({
    program: name,
    build: "WasmGC",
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
      build: harnessPlacement === "linear" ? "Linear memory" : "WasmGC",
      warm: relative(jsUs, wasmUs),
      cold: relative(coldJsUs, coldWasmUs),
    }));

const SMALL_PROGRAM_BUILDS = { "gc-native": "WasmGC", "linear-memory": "Linear memory" };

function smallProgramRows(rows) {
  const javascript = new Map(rows.filter(({ strategy }) => strategy === "js").map((row) => [row.name, row]));
  return rows
    .filter(({ strategy }) => SMALL_PROGRAM_BUILDS[strategy])
    .map(({ name, strategy, medianMs, coldMs, error, pausedUntil }) => ({
      program: name.replace("/", " / "),
      build: SMALL_PROGRAM_BUILDS[strategy],
      warm: relative(javascript.get(name)?.medianMs, medianMs),
      cold: relative(javascript.get(name)?.coldMs, coldMs),
      problem: pausedUntil ? "Not measured yet" : stops(error),
    }));
}

/** One row per name of a file that holds each scenario as a row of its own; `coldScenario` is the one shown as cold. */
function scenarioRows(rows, coldScenario, describe) {
  const find = (name, scenario) => rows.find((row) => row.name === name && row.scenario === scenario);
  const speed = (row) => (row ? relative(row.jsUs, row.wasmUs) : null);
  return [...new Set(rows.map(({ name }) => name))].map((name) => ({
    ...describe(name),
    warm: speed(find(name, "warm")),
    cold: speed(find(name, coldScenario)),
    problem: stops(find(name, "warm")?.error),
  }));
}

const wasmtimeRows = (rows) => scenarioRows(rows, "cold", (program) => ({ program, build: "WasmGC" }));

/** (#9235) Every lane but JavaScript itself, which is the scale. */
const acornRows = ({ benchmarks }) =>
  scenarioRows(
    benchmarks.filter(({ name }) => !name.startsWith("JavaScript")),
    "first",
    (build) => ({ program: "Acorn", build }),
  );

/** Every series: the file CI publishes, and how it becomes rows. */
export const SERIES = {
  acorn: { file: "acorn-benchmark.json", rows: acornRows },
  octane: { file: "octane.json", rows: octaneRows },
  npm: { file: "npm-compat-perf.json", rows: npmRows },
  small: { file: "latest.json", rows: smallProgramRows },
  wasmtime: { file: "wasm-host-wasmtime-hot-runtime.json", rows: wasmtimeRows },
};

const byWarmSpeed = (left, right) => (right.warm ?? 0) - (left.warm ?? 0);

/** A program is near V8 when it reaches at least a third of its speed, warm. */
const NEAR_V8 = 1 / 3;

/** The programs near V8, fastest first, each with its fastest build. */
export function nearV8(rows) {
  const fastest = new Map();
  for (const row of [...rows].sort(byWarmSpeed)) if (!fastest.has(row.program)) fastest.set(row.program, row);
  return [...fastest.values()].filter(({ warm }) => warm >= NEAR_V8);
}

function median(values) {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** One row per build: the median program. */
export function medians(rows) {
  const measured = rows.filter(({ warm }) => warm !== null);
  return [...new Set(measured.map(({ build }) => build))].map((build) => {
    const programs = measured.filter((row) => row.build === build);
    return {
      program: `Median of ${programs.length} programs`,
      build,
      warm: median(programs.map(({ warm }) => warm)),
      cold: median(programs.map(({ cold }) => cold)),
    };
  });
}

/** Every row, fastest program first, with the builds of a program next to each other. */
export function allRows(rows) {
  const sorted = [...rows].sort(byWarmSpeed);
  const programs = new Set(sorted.map(({ program }) => program));
  return [...programs].flatMap((name) => sorted.filter(({ program }) => program === name));
}
