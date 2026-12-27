// The OWN tests of react and react-dom, run against the published packages compiled to WebAssembly.
//
// React's tests load published builds the way React's own CI does (react-jest-program.mjs). Every one of them needs a
// renderer, `internal-test-utils` and a scheduler, about 1 MB of code, so many test files share one program. Both sides
// have jsdom's page. A test that fails in Node needs what this setup lacks (a window of its own, a package that React
// does not publish) and says nothing about js2.

import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { reactJestProgram } from "./react-jest-program.mjs";
import { GATED } from "./react-jest-shim.mjs";
import { installReactTestEnvironment } from "./react-test-environment.mjs";
import { setupReactPackages, setupReactUpstreamSuite } from "./setup-react-upstream-suite.mjs";
import {
  cliUpstreamHarness,
  compileAndRunUpstreamModule,
  createHarnessLogger,
  runNative,
  runUpstreamFile,
  summarizeUpstreamRuns,
  writeUpstreamReport,
} from "./upstream-suite-runner.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const GENERATED = join(HERE, ".react-upstream-packages", "generated");
/** How long the modules of a program are together at most. More would be faster in all, but need too much memory. */
const PROGRAM_LENGTH = 1_900_000;
const COMPILE_LIMIT_MS = 1_800_000;

async function onPage(run) {
  const page = installReactTestEnvironment();
  try {
    return await run();
  } finally {
    page.cleanup();
  }
}

const total = (sizes, counts = () => true) =>
  [...sizes].reduce((sum, [id, size]) => (counts(id) ? sum + size : sum), 0);

/**
 * Test files, as many to a program as `PROGRAM_LENGTH` allows, beside others that take about as much of the packages.
 * @param {Map<string, Map<string, number>>} modulesOf the length of each module that a test file takes, by its name
 */
function inPrograms(modulesOf) {
  const packages = (modules) => total(modules, (id) => !id.startsWith("packages/"));
  const files = [...modulesOf].sort(([, a], [, b]) => packages(a) - packages(b));
  const programs = [];
  let modules;
  for (const [file, own] of files) {
    const joined = new Map([...(modules ?? []), ...own]);
    if (modules && total(joined) <= PROGRAM_LENGTH) modules = joined;
    else {
      programs.push([]);
      modules = own;
    }
    programs.at(-1).push(file);
  }
  return programs;
}

/**
 * What `result` says about `file`: the name of each test begins with its file. A test that React expects to fail in
 * this build is left out, because it would pass with any fault of js2.
 */
function ofFile(result, file) {
  const own = result.native.names.flatMap((name, index) =>
    name.startsWith(`${file} > `) && !name.includes(GATED) ? [index] : [],
  );
  const pick = (run) => {
    if (!run) return run;
    const [names, statuses, errors] = [run.names, run.statuses, run.errors].map((all) =>
      own.map((index) => (index < run.count ? all?.[index] : undefined)),
    );
    return { ...run, count: own.length, names, statuses, errors };
  };
  return { file, result: { ...result, native: pick(result.native), wasm: pick(result.wasm) } };
}

const passes = ({ statuses }) => statuses.filter(Boolean).length;
const passedNames = ({ result: { native } }) => native.names.filter((_name, index) => native.statuses[index]);

/** Keep a short diagnostic for each affected file. The complete error stays in compile.details once per program. */
function compileFailure(compile) {
  if (!compile || compile.timeoutStage === "execution" || (compile.success && compile.validates)) return null;
  const message = String(
    compile.errors?.[0]?.message || compile.validationError || "Program failed to compile or validate",
  ).trim();
  return (message.match(/^FATAL ERROR:.*$/m)?.[0] ?? message.split("\n", 1)[0]).slice(0, 300);
}

/** Native admissions define the score. Only a matching Wasm outcome proves execution, including a failed assertion. */
export function summarizeReactPrograms({ programs, runs = [], alone = [], ...options }) {
  const files = [...runs];
  const failures = new Map();
  let executed = 0;
  for (const program of programs) {
    const { compile } = program.result;
    const failure = compileFailure(compile);
    // A worker that supplied no validated binary cannot establish a test verdict.
    const result = compile?.success && compile.validates ? program.result : { ...program.result, wasm: null };
    for (const file of program.files) {
      const run = ofFile(result, file);
      files.push(run);
      const { native, wasm } = run.result;
      if (failure) failures.set(file, failure);
      else if (wasm && !wasm.fatal) {
        for (let i = 0; i < native.count; i++) {
          if (
            native.statuses[i] === true &&
            native.names[i] === wasm.names[i] &&
            typeof wasm.statuses[i] === "boolean"
          ) {
            executed++;
          }
        }
      }
    }
  }

  const report = summarizeUpstreamRuns({ ...options, runs: files, programs });
  report.results.executed = executed;
  for (const test of report.results.tests) {
    if (test.status !== "failed" || !failures.has(test.file)) continue;
    test.status = "compile-failed";
    if (failures.get(test.file)) {
      test.compiledError = failures.get(test.file);
      failures.set(test.file, null);
    }
  }
  const together = new Set(files.flatMap(passedNames));
  report.extraction.failedTogether = alone.filter((name) => !together.has(name));
  return report;
}

/**
 * What a card says about the tests of react or react-dom. Only those count (`total`) that pass in Node with the same
 * setup; `harnessIncompatible` are the others.
 */
export function reactSuiteTests({ extraction, results }, sourceIssue) {
  return {
    kind: "upstream-suite",
    passed: results.passed,
    total: results.scored,
    executed: results.executed ?? results.scored,
    upstreamTestsSeen: extraction.testsRegistered,
    harnessIncompatible: extraction.nativeFailed,
    unavailableInfra: extraction.nativeFailed,
    sourceIssue,
  };
}

/**
 * @param {"react" | "react-dom"} name
 * @param {{ quiet?: boolean, only?: string }} [options] `only`: part of the paths of the test files to run
 */
async function runReactJestSuite(name, { quiet = false, only = "" } = {}) {
  const log = createHarnessLogger({ quiet });
  const { root: suiteRoot, pin } = setupReactUpstreamSuite();
  const setup = { suiteRoot, packages: setupReactPackages(), build: "production" };
  const testFiles = pin.suites[name];
  const selectedFiles = testFiles.filter((file) => file.includes(only));
  mkdirSync(GENERATED, { recursive: true });

  // A file without a test that can pass here is not worth compiling.
  const runs = [];
  const scorable = new Map();
  const missing = {};
  const alone = [];
  let gated = 0;
  for (const file of selectedFiles) {
    const { source, sizes, missing: missingOfFile } = reactJestProgram([file], setup);
    if (missingOfFile.length > 0) missing[file] = missingOfFile;
    const all = await runUpstreamFile(file, async () => ({
      native: await onPage(() => runNative(join(GENERATED, `${basename(file, ".js")}.ts`), source)),
    }));
    const run = ofFile(all.result, file);
    gated += all.result.native.count - run.result.native.count;
    alone.push(...passedNames(run));
    if (passes(run.result.native) > 0) scorable.set(file, sizes);
    // One with nothing but gated tests is no file without a result.
    else if (run.result.native.count > 0 || all.result.native.count === 0) runs.push(run);
  }

  const programs = [];
  for (const files of inPrograms(scorable)) {
    const { source } = reactJestProgram(files, setup);
    const label = `${name} program ${programs.length + 1}`;
    const program = await runUpstreamFile(
      label,
      () =>
        onPage(() =>
          compileAndRunUpstreamModule({
            generatedPath: join(GENERATED, `${label.replaceAll(" ", "-")}.ts`),
            source,
            nativeSource: source,
            timeoutMs: COMPILE_LIMIT_MS,
            workerEnv: { DOGFOOD_PAGE: "1" },
          }),
        ),
      { timeoutMs: 2 * COMPILE_LIMIT_MS },
    );
    programs.push({ ...program, files });
    const { native, wasm } = program.result;
    log(
      `[dogfood] ${label} (${files.length} files): ${passes(native)}/${native.count} native; ` +
        `${wasm ? passes(wasm) : 0}/${passes(native)} Wasm`,
    );
  }

  const report = summarizeReactPrograms({
    name: `${name}@${pin.tag}`,
    pin,
    testFiles,
    selectedFiles,
    runs,
    programs,
    alone,
  });
  Object.assign(report.extraction, { gated, missing });
  const reportPath = join(HERE, "report", `${name}-upstream-suite.json`);
  writeUpstreamReport(reportPath, report);
  log(`[dogfood] ${report.summary.headline}`);
  return report;
}

export const runReactSuite = (options) => runReactJestSuite("react", options);
export const runReactDomSuite = (options) => runReactJestSuite("react-dom", options);

// Invoke:  pnpm run dogfood:react-upstream-suite [-- --file=<part of a path>], and the same with react-dom
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argument = (name) => process.argv.find((of) => of.startsWith(`--${name}=`))?.slice(name.length + 3);
  cliUpstreamHarness((options) => runReactJestSuite(argument("package"), { ...options, only: argument("file") }));
}
