// The npm report (benchmarks/results/npm-compat.json) as programs of a speed table (benchmark-rows.js): how fast each
// package runs in every build, how its tests went, and in which order the packages stand.
import { lacksChosen, lanesFor, notMeasured, relative, TARGETS } from "./benchmark-speed-data.js";

/** The editions a package can require, oldest first. */
export const EDITIONS = [3, 5, ...Array.from({ length: 12 }, (_, index) => 2015 + index), "ESNext"];

/** The latest edition that runs `pkg`, as an index of EDITIONS; -1 when it is not known. */
export const editionOf = (pkg) => EDITIONS.indexOf(pkg.esEdition?.required);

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
  [/out of memory|heap limit|allocation failed/i, "Memory limit reached"],
  [/maximum call stack|stack overflow/i, "Stack limit reached"],
  [/timed? out|timeout|exceeded .*budget|compile-budget/i, "Time limit reached"],
  [/no Prepared home/, "Unresolved dynamic import"],
  [/computed_name|no exact AST-site plan/, "Unresolved module request"],
  [/dynamic code/, "Unsupported dynamic code"],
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

const pair = (compiledUs, nodeUs) =>
  Number.isFinite(compiledUs) && Number.isFinite(nodeUs) && compiledUs > 0 && nodeUs > 0
    ? { compiledUs, nodeUs }
    : null;

/** The speeds of a lane relative to Node, with the times behind them. */
function speeds(lane) {
  const warm = warmSpeed(lane);
  if (warm === null) return { warm, cold: null, problem: laneProblem(lane) };
  const coldTimes = lane.coldDiagnostic ? null : pair(lane.coldWasmUs, lane.coldNodeUs);
  const times = { warm: pair(lane.wasmUs, lane.nodeUs), cold: coldTimes };
  return { warm, cold: coldTimes && relative(coldTimes.nodeUs, coldTimes.compiledUs), times };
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

function lanes(pkg, report, history) {
  const without = (problem) => [{ build: "", warm: null, cold: null, problem }];
  if (noReport(pkg)) return without("No measurement report available");
  if (onlyTypes(pkg)) return without("Only types, nothing to run");
  if (!pkg.perf) return without("Not measured");
  const all = LANES.map(({ build, target, lane }) => ({
    build,
    ...speeds(pkg.perf.lanes?.[lane]),
    trend: trend(pkg, target, report, history),
  }));
  // One row is enough when every build stops for the same reason, whichever the visitor chooses.
  const [{ problem }] = all;
  const same = all.every((lane) => lane.warm === null && lane.problem === problem && lane.trend.length === 0);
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

const SUITES = {
  "official-suite": "own tests",
  "upstream-suite": "own tests",
  "upstream-unit": "one unit of its own tests",
  "upstream-api-vectors": "its own API examples",
  "api-workload": "sample inputs",
};

/** What the tests of a package are. A few sample inputs are not its own test suite, and never called so. */
export const suiteOf = ({ tests }) => SUITES[tests?.kind] ?? "sample operations";

const sampled = ({ tests }) => suiteOf({ tests }).startsWith("sample");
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

/** The programs with the lanes of one choice. */
export const forChoice = (programs, choice) =>
  programs.map((program) => ({ ...program, lanes: lanesFor(choice, program.lanes) }));

/** What to say when no program has figures for the choice, or null. */
export function missingChoice(programs, choice) {
  const lanes = programs.flatMap((program) => program.lanes);
  return lacksChosen(choice, lanes) ? `${notMeasured(choice)}.` : null;
}

/** The packages that run with at most the edition at `limit`. */
export const withinEdition = (programs, limit, withUnknown) =>
  programs.filter(({ pkg }) => (editionOf(pkg) < 0 ? withUnknown : editionOf(pkg) <= limit));

/** The fastest first in the chosen WebAssembly, which is the first lane. The native program decides where there is none. */
const fastest = (kind) => {
  const speed = ({ lanes }, index) => lanes[index]?.[kind] ?? 0;
  const compare = (left, right) => speed(right, 0) - speed(left, 0) || speed(right, 1) - speed(left, 1);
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

const share = (packages, fits) => ({ count: packages.filter(fits).length, of: packages.length });

/** How many packages compile, and how their tests went. */
export function totals(programs) {
  const packages = programs.map(({ pkg }) => pkg).filter(runs);
  const own = packages.filter((pkg) => !sampled(pkg));
  return [
    { ...share(packages, (pkg) => entryProblem(pkg) === null), label: "packages compile to valid WebAssembly" },
    { ...share(own, allPass), label: "pass all of their own tests that we run" },
    { ...share(packages.filter(sampled), allPass), label: "match Node on every sample input" },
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
