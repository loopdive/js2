// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Runs a package's own unit tests, from its repository at the measured release, in Node and compiled by js2. Node says
// which tests count: one that fails there fails for a reason of this setup. `--types` also checks what the package's
// functions return against its type definitions (`types.mjs`), in a report of its own: it changes the test files' imports.
//
//   node --import tsx tests/dogfood/own-tests/run.mjs --package semver [--only test/functions] [--native] [--types] [--json]
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";

import { compileProjectInWorker, summarizeUpstreamRuns, writeUpstreamReport } from "../upstream-suite-runner.mjs";
import { LINKS, announcementOf, setupOwnTests } from "./checkout.mjs";
import { useNamesOfNode } from "./computed-imports.mjs";
import { FILE_END, REGISTRY_EXPORTS, REGISTRY_IN_NODE_SOURCE, REGISTRY_SOURCE } from "./registry.mjs";
import { readSnapshots } from "./snapshots.mjs";
import { TYPES_FILE, checkReturns, definitionsOf } from "./types.mjs";

const PINS = JSON.parse(readFileSync(join(import.meta.dirname, "packages.json"), "utf8"));
export const hasOwnTests = (name) => Object.hasOwn(PINS, name);
export const ownTestNames = Object.keys(PINS);

const NATIVE_LIMIT_MS = 300_000;
/** The tests of glob take 13 minutes, next to another compile. */
const COMPILE_LIMIT_MS = 1_500_000;
/** Since this process began: a package has its own in CI, which gives it 350 minutes for everything. */
const TOTAL_LIMIT_MS = 9_000_000;
const NO_RESULT = { count: 0, names: [], statuses: [], errors: [] };

/** As `returns.js` says it. */
const UNCALLED = "no test calls it as its definition says";

const LATE = "the time for this package was over";
const OUT_OF_TIME = { failure: LATE, result: { ...NO_RESULT, fatal: LATE, compile: null, wasm: null } };

/** Announces a test file, so that its tests carry its name, and registers what has no framework. */
function announcement(root, file, previous, framework) {
  const path = JSON.stringify(`../../${file}`);
  const begin = `import { beginFile, register } from "../registry.ts";\n`;
  const name = `beginFile(${JSON.stringify(file)});\n`;
  // A script of assertions is one test.
  if (framework === "script") return `${begin}${name}register("the whole file", () => import(${path}));\n`;
  // CommonJS whose exported functions are the tests, as Node's `assert` and the `test` runner of old took them.
  if (framework === "exports")
    return `${begin}import assert from "../assert.js";
import * as tests from ${path};
${name}const all = tests.default ?? tests;
for (const name of Object.keys(all)) if (name.startsWith("test")) register(name, () => all[name](assert));\n`;
  const snapshots = readSnapshots(root, file);
  const store =
    Object.keys(snapshots).length === 0
      ? ""
      : `import { storeSnapshots } from "../snapshots.js";\nstoreSnapshots(${JSON.stringify(file)}, ${JSON.stringify(snapshots)});\n`;
  return `${previous ? `import ${JSON.stringify(`../../${previous}`)};\n` : ""}${begin}${name}${store}`;
}

/** The last test of each program has to fail. Where it passes, the results of the program say nothing. */
const CANARY = "a test that has to fail";
const canary = (previous, typed) => `${previous ? `import ${JSON.stringify(`../${previous}`)};\n` : ""}
${typed ? `import { registerReturns } from "./returns.js";\nregisterReturns(${JSON.stringify(TYPES_FILE)});` : ""}
import { beginFile, register } from "./registry.ts";
import { check, same } from "./checks.js";
beginFile(${JSON.stringify(CANARY)});
register("", () => check(same({ a: [1] }, { a: [2] }), undefined, "as it has to"));
`;

/** One program of all these test files. It starts in the repository's directory, the root of a compiled program. */
export function writeProgram(root, files, { name, framework, registry, first = "", typed = false }) {
  const frameworks = join(root, ".own-tests");
  writeFileSync(join(frameworks, "registry.ts"), registry);
  const registersItself = framework !== "script" && framework !== "exports";
  for (const other of readdirSync(join(frameworks, "begin"))) writeFileSync(join(frameworks, "begin", other), "");
  const lines = files.map((file, index) => {
    writeFileSync(join(frameworks, announcementOf(file)), announcement(root, file, files[index - 1], framework));
    return `import "./.own-tests/${announcementOf(file)}";${registersItself ? `\nimport ${JSON.stringify(`./${file}`)};` : ""}`;
  });
  writeFileSync(join(frameworks, "canary.js"), canary(registersItself ? files.at(-1) : undefined, typed));
  const source = `${first}${lines.join("\n")}\nimport "./.own-tests/canary.js";\nexport { ${REGISTRY_EXPORTS.join(", ")} } from "./.own-tests/registry.ts";\n`;
  const entry = join(root, `own-tests-${name}.mts`);
  writeFileSync(entry, source);
  return entry;
}

export function runInNode(entry) {
  const root = dirname(entry);
  const output = `${entry}.json`;
  rmSync(output, { force: true });
  const worker = join(import.meta.dirname, "native-worker.mjs");
  const args = [
    "--import",
    pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href,
    worker,
    entry,
    output,
    join(root, ".own-tests/registry-of-node.ts"),
  ];
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      args,
      { timeout: NATIVE_LIMIT_MS, maxBuffer: 1 << 28, cwd: root },
      (error, _out, stderr) => {
        try {
          const result = JSON.parse(readFileSync(output, "utf8"));
          // A name can hold a path, and the repository's directory is the root of a compiled program.
          const nameOfPath = (name) => name.replaceAll(`${root}/`, "/").replaceAll(root, "/");
          resolve({ ...result, names: result.names.map(nameOfPath) });
        } catch {
          resolve({ ...NO_RESULT, fatal: error?.killed ? "Node did not finish" : stderr.slice(-2000) });
        }
      },
    );
  });
}

/** The part of a program's result that belongs to one file, in the order that Node found its tests. */
export function resultOfFile(result, file) {
  const prefix = file + FILE_END;
  const at = result.names.flatMap((name, index) => (name.startsWith(prefix) ? [index] : []));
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

function failureOf({ compile, wasm }) {
  const failure =
    compile?.errors?.find(({ severity }) => severity !== "warning")?.message ?? compile?.validationError ?? wasm?.fatal;
  if (failure !== undefined && failure !== null) return failure;
  if (!wasm) return "no result";
  return resultOfFile(wasm, CANARY).statuses[0] === false ? undefined : "a test that has to fail did not fail";
}

/**
 * Runs the files as one program in the lane `run`. Where that gives no result, each half runs on its own, so a file
 * that stops a whole program costs only itself.
 */
async function runInHalves(files, run) {
  const isLate = performance.now() > TOTAL_LIMIT_MS;
  const outcome = isLate ? OUT_OF_TIME : await run(files);
  if (!outcome.failure || isLate || files.length === 1) return files.map((file) => ({ file, outcome }));
  const middle = Math.ceil(files.length / 2);
  return [...(await runInHalves(files.slice(0, middle), run)), ...(await runInHalves(files.slice(middle), run))];
}

export async function runOwnTests(name, { quiet = false, only = "", nativeOnly = false, typed = false } = {}) {
  const log = quiet ? () => {} : (line) => process.stderr.write(`[own tests] ${line}\n`);
  const pin = PINS[name];
  const { root, base, version, testFiles, deferred, computing, privateFiles } = await setupOwnTests(name, pin);
  const types = typed ? checkReturns({ root, base, name, testFiles }, definitionsOf(name)) : undefined;
  const selected = testFiles.filter((file) => !deferred.has(file) && file.includes(only));
  log(`${name}@${version}: ${selected.length} of ${testFiles.length} test files`);

  let programCount = 0;
  const native = await runInHalves(selected, async (files) => {
    const result = await runInNode(
      writeProgram(root, files, {
        name: `node-${programCount++}`,
        framework: pin.framework,
        registry: REGISTRY_IN_NODE_SOURCE,
        typed,
      }),
    );
    if (result.fatal) log(`Node, ${files.length} files: ${result.fatal.slice(0, 400)}`);
    return { result, failure: result.fatal };
  });
  const runs = new Map(
    native.map(({ file, outcome }) => {
      const { result } = outcome;
      return [
        file,
        { file, result: { native: result.fatal ? result : resultOfFile(result, file), compile: null, wasm: null } },
      ];
    }),
  );
  // Files that Node cannot run in one program do not run in one compiled program either.
  const measured = nativeOnly ? [] : native.filter(({ file }) => runs.get(file).result.native.count > 0);
  const groups = [...Map.groupBy(measured, ({ outcome }) => outcome).values()];

  if (measured.length > 0) await Promise.all(computing.map((file) => useNamesOfNode(root, file)));

  const programs = new Set();
  const compiled = [];
  for (const group of groups) {
    const files = group.map(({ file }) => file);
    const outcomes = await runInHalves(files, async (files) => {
      const entry = writeProgram(root, files, {
        name: `js2-${programCount++}`,
        framework: pin.framework,
        registry: REGISTRY_SOURCE,
        typed,
        first: existsSync(join(root, ".own-tests", LINKS)) ? `import "./.own-tests/${LINKS}";\n` : "",
      });
      const result = await compileProjectInWorker({
        generatedRoot: root,
        entryFile: basename(entry),
        files: {},
        timeoutMs: COMPILE_LIMIT_MS,
        workerEnv: { DOGFOOD_PLATFORM: "node", DOGFOOD_PRIVATE_FS: privateFiles },
      });
      const failure = failureOf(result);
      log(`js2, ${files.length} files, ${result.compile.durationMs} ms: ${failure?.slice(0, 600) ?? "ran"}`);
      return { result, failure };
    });
    compiled.push(...outcomes);
  }
  for (const { file, outcome } of compiled) {
    const { compile, wasm } = outcome.result;
    const run = runs.get(file);
    programs.add(outcome.result);
    run.result.compile = compile;
    run.result.wasm = outcome.failure
      ? { ...NO_RESULT, fatal: outcome.failure, names: undefined }
      : resultOfFile(wasm, file);
  }

  const report = summarizeUpstreamRuns({
    name: `${name}@${version}`,
    pin,
    testFiles,
    selectedFiles: selected,
    runs: [...runs.values()],
    programs: [...programs].map((result) => ({ result: { native: {}, ...result } })),
  });
  report.extraction.deferredFiles = Object.fromEntries(deferred);
  if (types) {
    const inNode = functionsThatFit(native.map(({ outcome }) => outcome.result));
    const inWasm = functionsThatFit(compiled.flatMap(({ outcome }) => outcome.result.wasm ?? []));
    const functions = [...inNode].map(([of, node]) => ({ of, node, wasm: inWasm.get(of) ?? null }));
    const counting = functions.filter(({ node }) => node === "fits");
    const passed = counting.filter(({ wasm }) => wasm === "fits").length;
    report.types = { ...types, passed, total: counting.length, functions };
    log(
      `return values as ${types.from} declares them: ${nativeOnly ? "" : `${passed} of `}${counting.length} functions`,
    );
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
      json: { type: "boolean" },
    },
  });
  for (const name of values.package ?? ownTestNames) {
    const report = await runOwnTests(name, { only: values.only, nativeOnly: values.native, typed: values.types });
    if (values.json) console.log(JSON.stringify(report));
  }
}
