// What the npm page says about one package beside its speed: the result of its tests in the table, and everything behind
// the figures when the package is opened.
import { element } from "./benchmark-bar.js";
import {
  editionOf,
  entryProblem,
  failure,
  hasScore,
  isOlder,
  moment,
  noReport,
  npmAddress,
  onlyTypes,
  OWN_TESTS,
  readable,
  suiteOf,
  WASMGC,
} from "./npm-compat-data.js";

const number = (value) => value.toLocaleString("en-US");
const count = (value, one, many = `${one}s`) => `${number(value)} ${value === 1 ? one : many}`;

function link(text, href, title) {
  const node = element("a", "", text);
  node.href = href;
  node.target = "_blank";
  node.rel = "noopener";
  if (title) node.title = title;
  return node;
}

const note = (text, kind = "") => element("span", `note ${kind}`.trim(), text);

const resultMissing = ({ total, executed = total }) => Math.max(0, total - executed);

const scored = ({ passed, total }) =>
  element("span", passed === total ? "pass" : "fail", `${number(passed)} / ${number(total)}`);

/** A note when the package's entry does not run. */
const entryNote = (pkg) => [entryProblem(pkg)].filter(Boolean).map((problem) => note(problem, "fail"));

/** The tests of a package in one build, `null` when this build is not tested. The entry is only checked for WasmGC. */
function resultInBuild(pkg, { build, tests }) {
  const notes = tests === pkg.tests ? entryNote(pkg) : [];
  if (!hasScore(tests)) return element("div", "", "–", note(tests ? "no result" : "not tested"), ...notes);
  const suite = suiteOf({ tests });
  if (suite !== OWN_TESTS) notes.unshift(note(suite));
  const result = element("div", "", scored(tests), ...notes);
  const missing = resultMissing(tests);
  result.title = `${build}: ${suite}${missing > 0 ? `, ${number(missing)} without a result` : ""}`;
  return result;
}

/** What the table shows of a program's tests: a result beside each build, or one for the package where only that is known. */
export const testResults = ({ pkg, lanes }) =>
  lanes.some(({ tests }) => tests !== undefined)
    ? { lanes: lanes.map((lane) => ({ ...lane, tests: resultInBuild(pkg, lane) })) }
    : { lanes, tests: testResult(pkg) };

/** The cell with the tests of a package. */
function testResult(pkg) {
  const { tests } = pkg;
  if (noReport(pkg)) return element("div", "", "–");
  if (onlyTypes(pkg)) return element("div", "", tests?.status === "typechecked" ? "Checked" : "–", note("types"));
  const parts = entryNote(pkg);
  if (!hasScore(tests)) return element("div", "", "–", note(tests ? "no result" : "not tested"), ...parts);
  return element("div", "", scored(tests), note(`${suiteOf(pkg)}, ${WASMGC}`), ...parts);
}

/** How the scored tests relate to all tests of the project. Only scored ones have a result from Node to compare with. */
function testScope(name, tests) {
  const scope = [];
  const { admitted, executed, registrationSites, upstreamTestsSeen, filesWithoutResult, harnessIncompatible } = tests;
  if (Number.isFinite(admitted)) scope.push(`${number(admitted)} selected`);
  if (Number.isFinite(executed)) {
    if (hasScore(tests)) scope.push(`${number(tests.total)} scored`);
    scope.push(`${number(executed)} executed`);
  }
  // Older React reports used the number of tests that fail in Node for both fields.
  const repeated = filesWithoutResult == null && ["react", "react-dom"].includes(name);
  const notRun = repeated ? 0 : (tests.unavailableInfra ?? 0);
  if (Number.isFinite(registrationSites)) {
    const definitions = `${number(registrationSites)} test definitions`;
    scope.push(notRun > 0 ? `${number(notRun)} of ${definitions} not run, their setup is missing` : definitions);
  } else {
    if (Number.isFinite(upstreamTestsSeen)) scope.push(`${number(upstreamTestsSeen)} in the project`);
    if (notRun > 0) scope.push(`${number(notRun)} skipped, their setup is missing`);
  }
  if (tests.quarantined > 0) scope.push(`${number(tests.quarantined)} left out, they do not compile`);
  if (tests.implementationInvalidTests > 0)
    scope.push(`${number(tests.implementationInvalidTests)} blocked by an invalid module`);
  if (filesWithoutResult > 0) scope.push(`${count(filesWithoutResult, "selected file")} without results`);
  if (harnessIncompatible > 0) scope.push(`${number(harnessIncompatible)} left out, they fail in Node too`);
  return scope.join(" · ");
}

function testsRow({ name, tests }) {
  if (!tests) return "Not tested";
  if (hasScore(tests)) {
    const score = `${number(tests.passed)} of ${number(tests.total)} (${suiteOf({ tests })})`;
    return [score, testScope(name, tests)].filter(Boolean).join(" · ");
  }
  const reason = readable(tests.reason ?? tests.status ?? "no scored cases");
  return [`No result: ${reason}`, testScope(name, tests)].filter(Boolean).join(" · ");
}

/** The tests in the builds that the other rows are not about. */
function testsInOtherBuilds({ pkg, lanes }) {
  const others = lanes.filter(({ tests }) => tests && tests !== pkg.tests);
  return Object.fromEntries(
    others.map(({ build, tests }) => {
      const reason = hasScore(tests) && resultMissing(tests) > 0 && failure(tests.reason, "some tests gave no result");
      return [`Tests, ${build}`, [testsRow({ name: pkg.name, tests }), reason].filter(Boolean).join(" · ")];
    }),
  );
}

/** Whether the results are the same as in Node. A test without a result is not a wrong result. */
function comparison({ tests, correctness }) {
  if (!correctness) return null;
  if (correctness.status === "verified") return "All results match Node";
  const missing = hasScore(tests) ? resultMissing(tests) : 0;
  if (missing > 0) return `${missing} of ${tests.total} scored cases without an execution result`;
  const reason = readable(correctness.reason ?? "no comparison");
  return correctness.status === "divergent" ? `Differs: ${reason}` : `Not verified: ${reason}`;
}

/** The first sample input with another result than in Node. Raw stacks and paths of the machine stay in the report. */
function firstDifference({ tests }) {
  const samples = tests?.kind === "api-workload" ? tests : tests?.packageApiWorkload;
  const input = samples?.cases?.find(({ match }) => match === false);
  if (!input) return null;
  const errorClass = /^([a-z]+Error):/i.exec(input.error)?.[1];
  const result =
    input.error === undefined
      ? `returned ${input.actual ?? "no number"}`
      : `threw (${failure(input.error, errorClass ?? "guest exception")})`;
  return `Input ${input.seed}: Node returned ${input.expected}, js2 ${result}`;
}

function firstFailedTest({ playground }) {
  const file = playground?.files?.find(({ status }) => status === "fail" || status === "compile_error");
  if (!file) return null;
  const failed = file.tests?.find(({ status }) => ["failed", "runtime-failed", "compile-failed"].includes(status));
  const name = failed?.name?.replace(`${file.path} > `, "");
  const place = [file.path?.split("/").at(-1), name].filter(Boolean).join(" · ");
  return file.status === "compile_error" ? `${place} (does not compile)` : place;
}

function sampleCalls({ packageApiWorkload: calls }) {
  if (hasScore(calls)) return `${calls.passed} of ${calls.total} match Node`;
  return failure(calls.reason, calls.status === "blocked" ? "Blocked" : "Not measured");
}

/** How the module that the package publishes as its entry compiles. */
function entryRow({ compile, entryIsBarrel }) {
  const parts = [];
  const samples = Object.values(compile?.categories ?? {}).map((category) => category?.sample);
  if (compile?.success === false) {
    parts.push(compile.timedOut ? "Time limit reached" : failure(samples.join(" "), "Does not compile"));
  }
  if (compile?.durationMs >= 0) parts.push(`${number(Math.round(compile.durationMs / 100) / 10)} s to compile`);
  if (compile?.success && Number.isSafeInteger(compile.binaryBytes) && compile.binaryBytes > 0)
    parts.push(`${number(Math.round(compile.binaryBytes / 1000))} kB`);
  // Other diagnostics can be harmless warnings about types.
  if (compile?.success && samples.some((text) => text?.startsWith("This code throws an error when it is reached:")))
    parts.push("some code throws if it is reached");
  if (entryIsBarrel) parts.push("only re-exports other packages");
  return parts.join(" · ");
}

function editionRow(pkg) {
  const edition = pkg.esEdition;
  if (editionOf(pkg) < 0 || !edition?.requiredLabel) return "Unknown";
  const { requiredLabel, syntaxLabel = requiredLabel, builtinsLabel = requiredLabel } = edition;
  const split = new Set([requiredLabel, syntaxLabel, builtinsLabel]).size > 1;
  const row = element("span", "", requiredLabel, split ? ` (syntax ${syntaxLabel}, library ${builtinsLabel})` : "");
  const evidence = [...(edition.evidence?.syntax ?? []), ...(edition.evidence?.builtins ?? [])].slice(0, 6);
  row.title = evidence.map(({ feature, file, line }) => `${feature}: ${file}:${line}`).join("\n");
  return row;
}

const microseconds = (us) => `${us.toLocaleString("en-US", { maximumSignificantDigits: 4 })} µs`;

/** The times behind a speed. */
function times({ times: measured, problem, build }) {
  const before = build ? `${build}: ` : "";
  if (!measured) return before + problem;
  const texts = ["warm", "cold"]
    .filter((kind) => measured[kind])
    .map((kind) => `${kind} ${microseconds(measured[kind].compiledUs)}, V8 ${microseconds(measured[kind].nodeUs)}`);
  return before + texts.join(" · ");
}

/** With an input that is known at compile time, the optimizer can compute part of the answer. */
function fixedInputRow({ warm, problem }) {
  return warm === null ? problem : `${warm.toFixed(2)}× of V8's speed, higher is better, WasmGC`;
}

// An issue here is a file of this project (plan/issues), shown by the dashboard. Its number can be another pull request's
// on GitHub. The address is relative because the site also runs in a subfolder.
const issueLink = (id, title) => link(`#${id}`, `dashboard/issue.html?id=${encodeURIComponent(id)}`, title);

function issues({ issue, knownBugs = [] }) {
  const all = [...(issue ? [issueLink(issue)] : []), ...knownBugs.map((bug) => issueLink(bug.issue, bug.summary))];
  return all.length > 0 ? element("span", "links", ...all) : null;
}

function links(pkg) {
  const { name, version, entryFile, playground } = pkg;
  const release = npmAddress(pkg);
  const sources = element("npm-package-links");
  sources.setAttribute("package-version", `${name}@${version}`);
  const row = element("span", "links", link("npm", release));
  if (entryFile) row.append(link(entryFile, `${release}?activeTab=code`, `The entry of ${name} ${version}`));
  row.append(sources);
  if (!onlyTypes(pkg) && !noReport(pkg) && playground?.kind !== "unavailable") {
    row.append(link("Tests in the playground", `./playground/?npm=${encodeURIComponent(name)}`));
  }
  return row;
}

function measuredRow(pkg) {
  const date = moment(pkg.measuredAt ?? pkg.refresh?.lastMeasuredAt);
  return isOlder(pkg) ? [date, "not measured again in the newest run"].filter(Boolean).join(", ") : date;
}

/** What is known of a package that ran, in the order of its rows. */
function resultRows(program) {
  const { pkg, lanes, fixedInput } = program;
  return {
    [`Tests, ${WASMGC}`]: testsRow(pkg),
    ...testsInOtherBuilds(program),
    [`Against Node, ${WASMGC}`]: comparison(pkg),
    "Sample calls": pkg.tests?.packageApiWorkload && sampleCalls(pkg.tests),
    "First difference": firstDifference(pkg),
    [`Failed test, ${WASMGC}`]: firstFailedTest(pkg),
    "Package entry": entryRow(pkg),
    "Measured call": pkg.perf?.sampleOp,
    "Times, lower is better":
      pkg.perf && element("span", "lines", ...lanes.map((lane) => element("span", "", times(lane)))),
    "Input known to the compiler": fixedInput && fixedInputRow(fixedInput),
  };
}

/** Everything about one program of the page. */
export function packageDetails(program) {
  const { pkg } = program;
  const results = noReport(pkg)
    ? { Status: "No measurement report available" }
    : onlyTypes(pkg)
      ? { Check: pkg.tests?.reason ?? "Not checked" }
      : resultRows(program);
  const rows = {
    ...results,
    "Needs edition": editionRow(pkg),
    Measured: noReport(pkg) ? null : measuredRow(pkg),
    Issues: issues(pkg),
    Links: links(pkg),
  };
  const list = element("dl");
  for (const [name, value] of Object.entries(rows)) {
    if (value) list.append(element("dt", "", name), element("dd", "", value));
  }
  return element("div", "", element("h4", "", "Results"), list);
}
