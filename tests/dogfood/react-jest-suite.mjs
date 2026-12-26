// The OWN tests of react and react-dom, run against the published packages compiled to WebAssembly.
//
// React's tests load published builds the way React's own CI does (react-jest-program.mjs). Every one of them needs a
// renderer, `internal-test-utils` and a scheduler, about 1 MB of code, so many test files share one program. Both sides
// have jsdom's page. A test that fails in Node needs what this setup lacks (a window of its own, a package that React
// does not publish) and says nothing about js2.

import { mkdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { reactJestProgram } from "./react-jest-program.mjs";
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
/** How much text of test files a program takes at most. More would be faster in all, but need too much memory. */
const PROGRAM_BYTES = 360_000;
const COMPILE_LIMIT_MS = 1_800_000;

async function onPage(run) {
  const page = installReactTestEnvironment();
  try {
    return await run();
  } finally {
    page.cleanup();
  }
}

/** Test files in their order, as many to a program as `PROGRAM_BYTES` allows. */
function inPrograms(files, sizeOf) {
  const programs = [];
  let room = 0;
  for (const file of files) {
    const size = sizeOf(file);
    if (size > room) {
      programs.push([]);
      room = PROGRAM_BYTES;
    }
    programs.at(-1).push(file);
    room -= size;
  }
  return programs;
}

/** What `result`, of a program of many files, says about `file`: the name of each test begins with its file. */
function ofFile(result, file) {
  const own = result.native.names.flatMap((name, index) => (name.startsWith(`${file} > `) ? [index] : []));
  const pick = (run) => {
    if (!run?.names) return run;
    const [names, statuses, errors] = [run.names, run.statuses, run.errors].map((all) =>
      own.map((index) => all[index]),
    );
    return { ...run, count: own.length, names, statuses, errors };
  };
  return { file, result: { ...result, native: pick(result.native), wasm: pick(result.wasm) } };
}

const passes = ({ statuses }) => statuses.filter(Boolean).length;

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
  const scorable = [];
  for (const file of selectedFiles) {
    const { source } = reactJestProgram([file], setup);
    const run = await runUpstreamFile(file, async () => ({
      native: await onPage(() => runNative(join(GENERATED, `${basename(file, ".js")}.ts`), source)),
    }));
    if (passes(run.result.native) > 0) scorable.push(file);
    else runs.push(run);
  }

  const programs = [];
  for (const files of inPrograms(scorable, (file) => statSync(join(suiteRoot, file)).size)) {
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
    programs.push(program);
    runs.push(...files.map((file) => ofFile(program.result, file)));
    const { native, wasm } = program.result;
    log(
      `[dogfood] ${label} (${files.length} files): ${passes(native)}/${native.count} native; ` +
        `${wasm ? passes(wasm) : 0}/${passes(native)} Wasm`,
    );
  }

  const report = summarizeUpstreamRuns({ name: `${name}@${pin.tag}`, pin, testFiles, selectedFiles, runs, programs });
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
