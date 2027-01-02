// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Runs a package's own unit tests, from its repository at the measured release, in Node and compiled by js2. Node says
// which tests count: one that fails there fails for a reason of this setup. `--types` also checks what the package's
// functions return against its type definitions (`types.mjs`), in a report of its own: it changes the test files' imports.
//
//   node --import tsx tests/dogfood/own-tests/run.mjs --package semver [--only test/functions] [--native] [--types]
//     [--all-targets] [--json]
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";

import { compileProjectInWorker, summarizeUpstreamRuns, writeUpstreamReport } from "../upstream-suite-runner.mjs";
import { GLOBALS, LINKS, setupOwnTests } from "./checkout.mjs";
import { useNamesOfNode } from "./computed-imports.mjs";
import { FILE_END, NOT_LOADED, REGISTRY_EXPORTS, REGISTRY_IN_NODE_SOURCE, REGISTRY_SOURCE } from "./registry.mjs";
import { readSnapshots } from "./snapshots.mjs";
import { TYPES_FILE, checkReturns, definitionsOf } from "./types.mjs";

const PINS = JSON.parse(readFileSync(join(import.meta.dirname, "packages.json"), "utf8"));
export const hasOwnTests = (name) => Object.hasOwn(PINS, name);
export const ownTestNames = Object.keys(PINS);

const NATIVE_LIMIT_MS = 300_000;
/** The tests of glob take 13 minutes, next to another compile. */
const COMPILE_LIMIT_MS = 1_500_000;
/** More than the worker gives the tests, for clang. */
const EXECUTABLE_LIMIT_MS = 1_200_000;
/** Since this process began: a package has its own in CI, which gives it 350 minutes for everything. */
const TOTAL_LIMIT_MS = 9_000_000;
/** What linear memory and the executables get together, after WasmGC is done. */
const LINEAR_LIMIT_MS = 5_400_000;
const NO_RESULT = { count: 0, names: [], statuses: [], errors: [] };

/** As `returns.js` says it. */
const UNCALLED = "no test calls it as its definition says";

const LATE = "the time for this package was over";
const OUT_OF_TIME = { failure: LATE, result: { ...NO_RESULT, fatal: LATE, compile: null, wasm: null } };

/** Runs a test file, and registers what has no framework. */
function loading(root, file, framework) {
  const [name, load] = [JSON.stringify(file), `() => import(${JSON.stringify(`./${file}`)})`];
  // A script of assertions is one test.
  if (framework === "script") return `beginFile(${name});\nregister("the whole file", ${load});\n`;
  // CommonJS whose exported functions are the tests, as Node's `assert` and the `test` runner of old took them.
  if (framework === "exports") return `registerExports(await loadFile(${name}, ${load}));\n`;
  const snapshots = readSnapshots(root, file);
  const hasSnapshots = Object.keys(snapshots).length > 0;
  return `${hasSnapshots ? `storeSnapshots(${name}, ${JSON.stringify(snapshots)});\n` : ""}await loadFile(${name}, ${load});\n`;
}

/** The last test of each program has to fail. Where it passes, the results of the program say nothing. */
const CANARY = "a test that has to fail";
const CANARY_SOURCE = `beginFile(${JSON.stringify(CANARY)});
register("", () => check(same({ a: [1] }, { a: [2] }), undefined, "as it has to"));
`;

/** One program of all these test files. It starts in the repository's directory, the root of a compiled program. */
export function writeProgram(root, files, { name, framework, registry, setup, first = "", typed = false }) {
  const frameworks = join(root, ".own-tests");
  writeFileSync(join(frameworks, "registry.ts"), registry);
  const names = GLOBALS[framework]?.join(", ");
  const globals = names
    ? `import { ${names} } from "./${framework}.js";\nObject.assign(globalThis, { ${names} });\n`
    : "";
  writeFileSync(join(frameworks, "globals.js"), globals);
  const ownSetup = setup ? `import ${JSON.stringify(`../${setup}`)};\n` : "";
  writeFileSync(
    join(frameworks, "setup.js"),
    `import "./globals.js";\n${ownSetup}import { endSetup } from "./registry.ts";\nendSetup();\n`,
  );
  const returns = typed
    ? `import { registerReturns } from "./.own-tests/returns.js";\nregisterReturns(${JSON.stringify(TYPES_FILE)});\n`
    : "";
  const source = `${first}import "./.own-tests/setup.js";
import { check, same } from "./.own-tests/checks.js";
${framework === "exports" ? `import { registerExports } from "./.own-tests/exports.js";\n` : ""}import { beginFile, loadFile, register } from "./.own-tests/registry.ts";
import { storeSnapshots } from "./.own-tests/snapshots.js";
${files.map((file) => loading(root, file, framework)).join("")}${returns}${CANARY_SOURCE}export { ${REGISTRY_EXPORTS.join(", ")} } from "./.own-tests/registry.ts";
`;
  const entry = join(root, `own-tests-${name}.mts`);
  writeFileSync(entry, source);
  return entry;
}

/** What a worker of this folder writes to `output`, or why it wrote nothing. */
function resultOfWorker(worker, [input, output, ...rest], { timeout, cwd }) {
  rmSync(output, { force: true });
  const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  const args = ["--import", loader, join(import.meta.dirname, worker), input, output, ...rest];
  return new Promise((resolve) => {
    execFile(process.execPath, args, { timeout, maxBuffer: 1 << 28, cwd }, (error, _out, stderr) => {
      try {
        resolve(JSON.parse(readFileSync(output, "utf8")));
      } catch {
        resolve({ ...NO_RESULT, fatal: error?.killed ? `${worker} did not finish` : stderr.slice(-2000) });
      }
    });
  });
}

export async function runInNode(entry) {
  const root = dirname(entry);
  const files = [entry, `${entry}.json`, join(root, ".own-tests/registry-of-node.ts")];
  const result = await resultOfWorker("native-worker.mjs", files, { timeout: NATIVE_LIMIT_MS, cwd: root });
  // A name can hold a path, and the repository's directory is the root of a compiled program.
  const nameOfPath = (name) => name.replaceAll(`${root}/`, "/").replaceAll(root, "/");
  return { ...result, names: result.names.map(nameOfPath) };
}

/** Runs the tests of a module for linear memory as a program for this machine. */
export const runAsExecutable = (binary) =>
  resultOfWorker("executable-worker.mjs", [binary, `${binary}.json`], { timeout: EXECUTABLE_LIMIT_MS });

/** The part of a program's result that belongs to one file, in the order that Node found its tests. */
export function resultOfFile(result, file) {
  const prefix = file + FILE_END;
  const at = result.names.flatMap((name, index) => (name.startsWith(prefix) ? [index] : []));
  const broken = at.find((index) => result.names[index] === prefix + NOT_LOADED);
  if (broken !== undefined) return { ...NO_RESULT, fatal: result.errors?.[broken] || NOT_LOADED };
  return {
    count: at.length,
    names: at.map((index) => result.names[index].slice(prefix.length)),
    statuses: at.map((index) => result.statuses[index]),
    errors: at.map((index) => result.errors?.[index] ?? ""),
  };
}

/**
 * What the checks of `returns.js` say of each function over all programs: "fits" where one program calls it and none
 * gets a wrong value, otherwise the first complaint about a value, or that no test calls it.
 */
function functionsThatFit(results) {
  const all = new Map();
  for (const result of new Set(results)) {
    const { names, statuses, errors } = resultOfFile(result, TYPES_FILE);
    names.forEach((name, index) => {
      const outcome = statuses[index] === true ? "fits" : errors[index] || "failed";
      const before = all.get(name) ?? UNCALLED;
      if (before === UNCALLED || (before === "fits" && outcome !== UNCALLED)) all.set(name, outcome);
    });
  }
  return all;
}

const namesOf = (files) => (files.length === 1 ? files[0] : `${files.length} files`);

function failureOf({ compile, wasm }) {
  const failure =
    compile?.errors?.find(({ severity }) => severity !== "warning")?.message ?? compile?.validationError ?? wasm?.fatal;
  if (failure !== undefined && failure !== null) return failure;
  if (!wasm) return "no result";
  return resultOfFile(wasm, CANARY).statuses[0] === false ? undefined : "a test that has to fail did not fail";
}

/** The two programs that may run in place of one that gave no result: the files it names and the others, or halves. */
function splitFiles(files, named = []) {
  const rest = files.filter((file) => !named.includes(file));
  if (rest.length > 0 && rest.length < files.length) return [named, rest];
  const middle = Math.ceil(files.length / 2);
  return [files.slice(0, middle), files.slice(middle)];
}

/**
 * Runs the files as one program in the lane `run`. Where that gives no result, each part runs on its own, so a file
 * that stops a whole program costs only itself.
 */
async function runInParts(files, run, limitMs = TOTAL_LIMIT_MS) {
  const isLate = performance.now() > limitMs;
  const outcome = isLate ? OUT_OF_TIME : await run(files);
  if (!outcome.failure || isLate || files.length === 1) return files.map((file) => ({ file, outcome }));
  const outcomes = [];
  for (const part of splitFiles(files, outcome.named)) outcomes.push(...(await runInParts(part, run, limitMs)));
  return outcomes;
}

/**
 * Runs files as one program in Node. Their own runner has a process for each file, so a file whose tests hold only when
 * it is alone is disturbed by another one, by a changed prototype for example. Such files get a program without the rest.
 */
function nodeLane(run) {
  const alone = new Map();
  const runAlone = async (file) => {
    if (!alone.has(file)) alone.set(file, await run([file]));
    return alone.get(file);
  };
  const passes = (result, file) => resultOfFile(result, file).statuses.filter((status) => status === true).length;
  return async (files) => {
    const result = files.length === 1 ? await runAlone(files[0]) : await run(files);
    if (result.fatal || files.length === 1) return { result, failure: result.fatal };
    const disturbed = [];
    for (const file of files) {
      const { count } = resultOfFile(result, file);
      // Without a test at all, the one before it may have imported the same file.
      const isWhole = count > 0 && passes(result, file) === count;
      if (!isWhole && passes(await runAlone(file), file) > passes(result, file)) disturbed.push(file);
    }
    if (disturbed.length > 0)
      return { result, failure: `${namesOf(disturbed)}: other tests disturb them`, named: disturbed };
    return { result };
  };
}

export async function runOwnTests(
  name,
  { quiet = false, only = "", nativeOnly = false, typed = false, allTargets = false } = {},
) {
  const log = quiet ? () => {} : (line) => process.stderr.write(`[own tests] ${line}\n`);
  const pin = PINS[name];
  const { root, base, version, testFiles, deferred, computing, privateFiles } = await setupOwnTests(name, pin);
  const types = typed ? checkReturns({ root, base, name, testFiles }, definitionsOf(name)) : undefined;
  const selected = testFiles.filter((file) => !deferred.has(file) && file.includes(only));
  log(`${name}@${version}: ${selected.length} of ${testFiles.length} test files`);

  let programCount = 0;
  const program = (lane, files, registry, first) =>
    writeProgram(root, files, {
      name: `${lane}-${programCount++}`,
      framework: pin.framework,
      setup: pin.setup,
      registry,
      first,
      typed,
    });
  const runAsNode = nodeLane((files) => runInNode(program("node", files, REGISTRY_IN_NODE_SOURCE)));
  const native = await runInParts(selected, async (files) => {
    const outcome = await runAsNode(files);
    if (outcome.failure) log(`Node, ${namesOf(files)}: ${outcome.failure.slice(0, 400)}`);
    return outcome;
  });
  const inNode = new Map(
    native.map(({ file, outcome: { result } }) => [file, result.fatal ? result : resultOfFile(result, file)]),
  );
  // Where no test holds in Node, none counts.
  const measured = nativeOnly ? [] : native.filter(({ file }) => inNode.get(file).statuses.includes(true));
  // What Node could run together, js2 does too.
  const groups = [...Map.groupBy(measured, ({ outcome }) => outcome).values()].map((group) =>
    group.map(({ file }) => file),
  );

  if (measured.length > 0) await Promise.all(computing.map((file) => useNamesOfNode(root, file)));

  const compileNow = async (target, files) => {
    const links = existsSync(join(root, ".own-tests", LINKS)) ? `import "./.own-tests/${LINKS}";\n` : "";
    const entry = program("js2", files, REGISTRY_SOURCE, links);
    const binary = target === "linear" ? `${entry}.wasm` : undefined;
    const result = await compileProjectInWorker({
      generatedRoot: root,
      entryFile: basename(entry),
      files: {},
      timeoutMs: COMPILE_LIMIT_MS,
      workerEnv: {
        DOGFOOD_PLATFORM: "node",
        DOGFOOD_PRIVATE_FS: privateFiles,
        // The optimizer doubles the time, and programs with much of Node's library then reach the limit.
        DOGFOOD_PREFER: "quick-build",
        DOGFOOD_TARGET: target,
        ...(binary && { DOGFOOD_BINARY: binary }),
      },
    });
    const failure = failureOf(result);
    log(`${target}, ${namesOf(files)}, ${result.compile.durationMs} ms: ${failure?.slice(0, 600) ?? "ran"}`);
    const isIn = ({ file }, test) => file !== undefined && resolve(root, file) === join(root, test);
    const errors = (result.compile?.errors ?? []).filter(({ severity }) => severity === "error");
    return { result, failure, binary, named: files.filter((test) => errors.some((error) => isIn(error, test))) };
  };
  const programs = new Map();
  /** Runs the files as one module. The executable of the same files is made from that module, too. */
  const runAsModule = (target) => (files) => {
    const key = JSON.stringify([target, files]);
    if (!programs.has(key)) programs.set(key, compileNow(target, files));
    return programs.get(key);
  };
  const runNatively = async (files) => {
    const linear = await runAsModule("linear")(files);
    if (linear.failure) return linear;
    const result = { compile: linear.result.compile, wasm: await runAsExecutable(linear.binary) };
    const failure = failureOf(result);
    log(`native, ${namesOf(files)}: ${failure?.slice(0, 600) ?? "ran"}`);
    return { result, failure };
  };
  const runGroups = async (run, limitMs) => {
    const outcomes = [];
    for (const files of groups) outcomes.push(...(await runInParts(files, run, limitMs)));
    return outcomes;
  };
  const standalone = await runGroups(runAsModule("standalone"));

  /** The report of one target. A file that it did not run has no result there. */
  const reportOf = (lane) => {
    const outcomes = new Map(lane.map(({ file, outcome }) => [file, outcome]));
    const runs = selected.map((file) => {
      const { result, failure } = outcomes.get(file) ?? {};
      const fatal = { ...NO_RESULT, fatal: failure, names: undefined };
      const wasm = result ? (failure ? fatal : resultOfFile(result.wasm, file)) : null;
      return { file, result: { native: inNode.get(file), compile: result?.compile ?? null, wasm } };
    });
    const results = [...new Set(lane.map(({ outcome }) => outcome.result))];
    return summarizeUpstreamRuns({
      name: `${name}@${version}`,
      pin,
      testFiles,
      selectedFiles: selected,
      runs,
      programs: results.map((result) => ({ result: { native: {}, ...result } })),
    });
  };
  const report = reportOf(standalone);
  report.extraction.deferredFiles = Object.fromEntries(deferred);
  if (types) {
    const fitInNode = functionsThatFit(native.map(({ outcome }) => outcome.result));
    const fitInWasm = functionsThatFit(standalone.flatMap(({ outcome }) => outcome.result.wasm ?? []));
    const functions = [...fitInNode].map(([of, node]) => ({ of, node, wasm: fitInWasm.get(of) ?? null }));
    const counting = functions.filter(({ node }) => node === "fits");
    const passed = counting.filter(({ wasm }) => wasm === "fits").length;
    report.types = { ...types, passed, total: counting.length, functions };
    log(
      `return values as ${types.from} declares them: ${nativeOnly ? "" : `${passed} of `}${counting.length} functions`,
    );
  }
  if (allTargets && !nativeOnly) {
    const limitMs = performance.now() + LINEAR_LIMIT_MS;
    const lanes = { linear: runAsModule("linear"), native: runNatively };
    report.targets = {};
    for (const [target, run] of Object.entries(lanes)) {
      const lane = await runGroups(run, limitMs);
      const { passed, scored, executed, tests } = reportOf(lane).results;
      const reason = lane.find(({ outcome }) => outcome.failure)?.outcome.failure;
      report.targets[target] = { passed, total: scored, executed, ...(reason && { reason }), tests };
      log(`${target}: ${passed} of ${scored} original tests pass`);
    }
  }
  const path = join(
    dirname(import.meta.dirname),
    "report",
    `own-tests-${name.replace("/", "__")}${typed ? ".types" : ""}.json`,
  );
  writeUpstreamReport(path, report);
  log(`${report.summary.headline}\n  ${path}`);
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      package: { type: "string", multiple: true },
      only: { type: "string" },
      native: { type: "boolean" },
      types: { type: "boolean" },
      "all-targets": { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  for (const name of values.package ?? ownTestNames) {
    const report = await runOwnTests(name, {
      only: values.only,
      nativeOnly: values.native,
      typed: values.types,
      allTargets: values["all-targets"],
    });
    if (values.json) console.log(JSON.stringify(report));
  }
}
