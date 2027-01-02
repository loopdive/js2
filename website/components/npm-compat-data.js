// The npm report (benchmarks/results/npm-compat.json) as programs of a speed table (benchmark-rows.js): how fast each
// package runs in every build, how its tests went, and in which order the packages stand.
import { relative, speedsFrom, TARGETS } from "./benchmark-speed-data.js";

/** The editions a package can require, oldest first. */
export const EDITIONS = [3, 5, ...Array.from({ length: 12 }, (_, index) => 2015 + index), "ESNext"];

/** The latest edition that runs `pkg`, as an index of EDITIONS; -1 when it is not known. */
export const editionOf = (pkg) => EDITIONS.indexOf(pkg.esEdition?.required);

/** What a report says about a whole package is about this build. */
export const WASMGC = TARGETS.wasmgc.label;

const LANES = Object.values(TARGETS).map(({ label, target }) => ({ build: label, target, lane: `${target}Dynamic` }));

/** A package whose measurement failed has no report; its compile flags are placeholders. */
export const noReport = ({ tests }) => tests?.status === "refresh-failed";
export const onlyTypes = ({ shape }) => shape === "declarations";
const runs = (pkg) => !noReport(pkg) && !onlyTypes(pkg);

/** Results that do not come from the newest run. */
export const isOlder = ({ refresh }) => refresh?.status === "stale";

// Failures

/** Known classes of failure. Compiler internals, paths and raw process logs stay out of the page. */
const FAILURES = [
  [/out of memory|heap limit|allocation failed|less than \d+ MB of memory/i, "Memory limit reached"],
  [/maximum call stack|stack overflow/i, "Stack limit reached"],
  [/timed? out|timeout|exceeded .*budget|compile-budget/i, "Time limit reached"],
  [/no Prepared home/, "Unresolved dynamic import"],
  [/computed_name|no exact AST-site plan/, "Unresolved module request"],
  [/\bdynamic code\b/, "Unsupported dynamic code"],
  [/not in scope/, "Unresolved identifier"],
  [/runtimeerror|trapped/i, "Runtime error"],
];
export const failure = (reason, otherwise) =>
  FAILURES.find(([pattern]) => pattern.test(String(reason ?? "")))?.[1] ?? otherwise;

/** An old report names an exception of the program only by its type. */
export const readable = (reason) =>
  String(reason).replace("[object WebAssembly.Exception]", "Guest exception (payload unavailable)");

const LANE_PROBLEMS = {
  "host-import-error": "Host imports required",
  "validation-error": "Wasm validation failed",
  skipped: "Skipped",
  "result-mismatch": "Result mismatch",
  "oracle-unavailable": "Node comparison unavailable",
  "runtime-error": "Runtime error",
  unsupported: "Can't be compiled",
};

function laneProblem(lane) {
  if (/requires external runtime input\. Static evaluation is disabled\.$/.test(lane?.reason))
    return "Runtime input required";
  if (lane?.status === "compile-error") return failure(lane.diagnostic, "Benchmark did not compile");
  return LANE_PROBLEMS[lane?.status] ?? "Not measured";
}

// Speed

/** The warm speed of a lane. The median of its paired runs can differ from the quotient of the median times. */
function warmSpeed(lane) {
  if (!lane || (lane.status && lane.status !== "measured")) return null;
  const speed = Number(lane.ratio ?? relative(lane.nodeUs, lane.wasmUs));
  return Number.isFinite(speed) && speed > 0 ? speed : null;
}

/** Times of a build and of V8 count only together. */
const pair = (...times) => (times.every((us) => Number.isFinite(us) && us > 0) ? times : []);

/** The speeds of a lane relative to V8, with the times behind them. */
function speeds(lane) {
  const warm = warmSpeed(lane);
  if (warm === null) return { warm, cold: null, problem: laneProblem(lane) };
  const [wasmCold, nodeCold] = lane.coldDiagnostic ? [] : pair(lane.coldWasmUs, lane.coldNodeUs);
  const [wasmWarm, nodeWarm] = pair(lane.wasmUs, lane.nodeUs);
  const own = {
    cold: wasmCold,
    warm: wasmWarm,
    steps: lane.coldWasmSteps,
    bytes: lane.executableBytes ?? lane.binaryBytes,
  };
  const node = { cold: nodeCold, warm: nodeWarm, steps: lane.coldNodeSteps, bytes: lane.nodeBytes };
  return { ...speedsFrom(own, node), warm };
}

/**
 * The warm speeds of one build over time. Only runs of the same compiler (#8054) and of the same measured call count. A
 * package that was not measured again adds no point for the newest run.
 */
function trend(pkg, target, { generatedAt, performanceMethodology }, runs) {
  const points = runs
    .filter(({ compilerPath }) => compilerPath === performanceMethodology?.compilerPath)
    .filter(({ packages }) => packages?.[pkg.name] && packages[pkg.name].workloadId === pkg.perf?.workloadId)
    .map((run) => ({ time: Date.parse(run.generatedAt), speed: run.packages[pkg.name][target]?.dynamic }));
  const newest = { time: Date.parse(generatedAt), speed: warmSpeed(pkg.perf?.lanes?.[`${target}Dynamic`]) };
  if (!isOlder(pkg) && !points.some(({ time }) => time === newest.time)) points.push(newest);
  return points.filter(({ time, speed }) => time > 0 && speed > 0).sort((left, right) => left.time - right.time);
}

/**
 * The tests of a package in one build: undefined where it says nothing about single builds, null where this one is not
 * tested. What a report says about a package's tests is about WasmGC, unless `targets` says more.
 */
function testsIn({ tests }, target) {
  if (Object.keys(tests?.targets ?? {}).length === 0) return undefined;
  return target === TARGETS.wasmgc.target ? tests : (tests.targets[target] ?? null);
}

function lanes(pkg, report, history) {
  const without = (problem) => [{ build: "", warm: null, cold: null, problem }];
  if (noReport(pkg)) return without("No measurement report available");
  if (onlyTypes(pkg)) return without("Only types, nothing to run");
  const all = LANES.map(({ build, target, lane }) => ({
    build,
    ...speeds(pkg.perf?.lanes?.[lane]),
    trend: trend(pkg, target, report, history),
    tests: testsIn(pkg, target),
  }));
  // One row is enough when every build stops for the same reason, and the tests are not told apart either.
  const [{ problem }] = all;
  const same = all.every(
    (lane) => lane.warm === null && lane.problem === problem && lane.trend.length === 0 && !lane.tests,
  );
  return same ? without(problem) : all;
}

// Tests

/** A suite has a score only when it says how many of its tests passed. */
export const hasScore = (tests) =>
  (!tests?.status || tests.status === "measured") &&
  Number.isInteger(tests?.total) &&
  tests.total > 0 &&
  Number.isInteger(tests.passed) &&
  tests.passed >= 0 &&
  tests.passed <= tests.total;

export const OWN_TESTS = "own tests";

const SUITES = {
  "official-suite": OWN_TESTS,
  "upstream-suite": OWN_TESTS,
  "upstream-unit": "one unit of its own tests",
  "upstream-api-vectors": "its own API examples",
  "api-workload": "sample inputs",
};

/** What the tests of a package are. A few sample inputs are not its own test suite, and never called so. */
export const suiteOf = ({ tests }) => SUITES[tests?.kind] ?? "sample operations";

export const ownTests = ({ tests }) => !suiteOf({ tests }).startsWith("sample");
/** Tests that fail in Node too are left out of the score, files without a result are not. */
const allPass = ({ tests }) => hasScore(tests) && tests.passed === tests.total && !tests.filesWithoutResult;

/** Why a package's entry does not run, or null. */
export function entryProblem(pkg) {
  if (!runs(pkg)) return null;
  if (!pkg.compile?.success) return pkg.compile?.success === false ? "entry does not compile" : "entry not compiled";
  return pkg.validation?.validates ? null : "entry does not run";
}

// The page

/** What stands below a package's name. The parent can need another version than the tested one. */
export const packageNote = ({ version }, parent) =>
  [version, parent && `also installed by ${parent}`].filter(Boolean).join(" · ");

export function npmAddress({ name, version }) {
  const page = `https://www.npmjs.com/package/${name}`;
  return version ? `${page}/v/${encodeURIComponent(version)}` : page;
}

/** Every package of a report as a program, the most downloaded first. `parents` names the package that brings it along. */
export function npmPrograms(report, { history, parents } = {}) {
  const downloads = ({ weeklyDownloads }) => weeklyDownloads ?? Number.NEGATIVE_INFINITY;
  return [...report.packages]
    .sort((left, right) => downloads(right) - downloads(left) || left.name.localeCompare(right.name))
    .map((pkg) => {
      const parent = parents?.[pkg.name];
      return {
        name: pkg.name,
        note: packageNote(pkg, parent),
        pkg,
        parent,
        lanes: lanes(pkg, report, history?.runs ?? []),
        fixedInput: pkg.perf?.lanes?.standalone && speeds(pkg.perf.lanes.standalone),
      };
    });
}

/** The packages that run with at most the edition at `limit`. */
export const withinEdition = (programs, limit, withUnknown) =>
  programs.filter(({ pkg }) => (editionOf(pkg) < 0 ? withUnknown : editionOf(pkg) <= limit));

/** The best WebAssembly build decides, and the native program between packages where that is the same or missing. */
const fastest = (kind) => {
  const best = (lanes) => Math.max(0, ...lanes.map((lane) => lane[kind] ?? 0));
  const isNative = ({ build }) => build === TARGETS.native.label;
  const wasm = ({ lanes }) => best(lanes.filter((lane) => !isNative(lane)));
  const native = ({ lanes }) => best(lanes.filter(isNative));
  const compare = (left, right) => wasm(right) - wasm(left) || native(right) - native(left);
  return (programs) => [{ title: "", programs: [...programs].sort(compare) }];
};

/** Packages that are installed for themselves come first, then those that others bring along. */
const byPopularity = (programs) => [
  { title: "Packages", programs: programs.filter(({ pkg, parent }) => !parent && !onlyTypes(pkg)) },
  { title: "Installed by other packages", programs: programs.filter(({ pkg, parent }) => parent && !onlyTypes(pkg)) },
  { title: "Types only", programs: programs.filter(({ pkg }) => onlyTypes(pkg)) },
];

const ORDERS = { popular: byPopularity, warm: fastest("warm"), cold: fastest("cold") };

/** The programs in one of the orders, as the groups of the page. */
export const ordered = (order, programs) => ORDERS[order](programs).filter((group) => group.programs.length > 0);

/** A result that packages can be listed by. Without a score, a package neither passed its tests nor failed them. */
const result = (label, fits) => ({ label, fits });
const tested =
  (own, passed) =>
  ({ tests }) =>
    hasScore(tests) && ownTests({ tests }) === own && allPass({ tests }) === passed;

/** The results of the packages that run, by the choice that they belong to. A package is listed by its main tests. */
export const RESULTS = {
  compile: {
    yes: result("Yes", (pkg) => entryProblem(pkg) === null),
    no: result("No", (pkg) => entryProblem(pkg) !== null),
  },
  tests: {
    "own-pass": result("Own tests pass", tested(true, true)),
    "own-fail": result("Own tests fail", tested(true, false)),
    "node-same": result("Samples match Node", tested(false, true)),
    "node-differs": result("Samples differ", tested(false, false)),
    none: result("No result", ({ tests }) => !hasScore(tests)),
  },
};

/** The programs with the chosen results. `chosen` tells the result of a choice, or "all". */
export function withResults(programs, chosen) {
  const wanted = Object.entries(RESULTS)
    .filter(([choice]) => chosen(choice) !== "all")
    .map(([choice, results]) => results[chosen(choice)].fits);
  return wanted.length > 0 ? programs.filter(({ pkg }) => [runs, ...wanted].every((fits) => fits(pkg))) : programs;
}

const share = (packages, fits) => ({ count: packages.filter(fits).length, of: packages.length });

/** How many packages compile, and how their tests went. */
export function totals(programs) {
  const packages = programs.map(({ pkg }) => pkg).filter(runs);
  const samples = packages.filter((pkg) => !ownTests(pkg));
  const { compile, tests } = RESULTS;
  return [
    { ...share(packages, compile.yes.fits), label: `packages compile to valid WebAssembly (${WASMGC})` },
    {
      ...share(packages.filter(ownTests), tests["own-pass"].fits),
      label: `pass all of their own tests that we run on ${WASMGC}`,
    },
    { ...share(samples, tests["node-same"].fits), label: `match Node on every sample input on ${WASMGC}` },
  ].filter(({ of }) => of > 0);
}

const stamp = (iso) => `${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC`;
export const moment = (iso) => (Number.isNaN(Date.parse(iso)) ? "" : stamp(iso));

/**
 * When the packages were measured. Each is measured on its own, so some can be hours or days behind the newest. Few are
 * named, and each says its own date in its details.
 */
export function measuredSummary({ generatedAt, measuredRange, refresh, packages = [] }) {
  const newest = moment(measuredRange?.newest ?? generatedAt);
  const missing = packages.filter(noReport).map(({ name }) => name);
  const total = refresh?.totalCount ?? packages.length;
  if (!newest || (missing.length > 0 && missing.length === total)) return "No measurement reports available";
  const older = (refresh?.stalePackages ?? []).filter((name) => !missing.includes(name));
  const parts = [newest];
  if (older.length > 0) {
    const oldest = measuredRange?.oldest;
    const which = older.length <= 5 ? older.join(", ") : `${older.length} of ${total} packages`;
    parts.push(`${which} measured earlier${oldest ? `, the first on ${moment(oldest)}` : ""}`);
  }
  if (missing.length > 0) parts.push(`${missing.length} without a report`);
  return parts.join(" · ");
}

async function json(url) {
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** What only adds to a page is left out when it cannot be loaded. */
export const loadOptional = (url) => (url ? json(url).catch(() => undefined) : undefined);

/** The report at `src` and its programs. Without the history there are no trends, without `parents` all are one group. */
export async function loadReport({ src, "history-src": history, "parents-src": parents }) {
  const [report, ...rest] = await Promise.all([json(src), loadOptional(history), loadOptional(parents)]);
  return { report, programs: npmPrograms(report, { history: rest[0], parents: rest[1] }) };
}
