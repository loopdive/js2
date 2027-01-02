// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Runs a package's own unit tests, from its repository at the measured release, in Node and compiled by js2. Node says
// which tests count: one that fails there fails for a reason of this setup.
//
//   node --import tsx tests/dogfood/own-tests/run.mjs --package semver [--only test/functions] [--native] [--json]
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";

import { compileProjectInWorker, summarizeUpstreamRuns, writeUpstreamReport } from "../upstream-suite-runner.mjs";
import { GLOBALS, LINKS, announcementOf, setupOwnTests } from "./checkout.mjs";
import { FILE_END, REGISTRY_EXPORTS, REGISTRY_IN_NODE_SOURCE, REGISTRY_SOURCE } from "./registry.mjs";
import { readSnapshots } from "./snapshots.mjs";

const PINS = JSON.parse(readFileSync(join(import.meta.dirname, "packages.json"), "utf8"));
export const hasOwnTests = (name) => Object.hasOwn(PINS, name);
export const ownTestNames = Object.keys(PINS);

const NATIVE_LIMIT_MS = 300_000;
const COMPILE_LIMIT_MS = 600_000;
/** Since this process began: a package has its own in CI, which gives it 350 minutes for everything. */
const TOTAL_LIMIT_MS = 9_000_000;
const NO_RESULT = { count: 0, names: [], statuses: [], errors: [] };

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
const canary = (previous) => `${previous ? `import ${JSON.stringify(`../${previous}`)};\n` : ""}
import { beginFile, register } from "./registry.ts";
import { check, same } from "./checks.js";
beginFile(${JSON.stringify(CANARY)});
register("", () => check(same({ a: [1] }, { a: [2] }), undefined, "as it has to"));
`;

/** One program of all these test files. It starts in the package's directory, which a compiled program has as its root. */
export function writeProgram(root, files, { name, framework, registry, setup, first = "" }) {
  const frameworks = join(root, ".own-tests");
  writeFileSync(join(frameworks, "registry.ts"), registry);
  const registersItself = framework !== "script" && framework !== "exports";
  for (const other of readdirSync(join(frameworks, "begin"))) writeFileSync(join(frameworks, "begin", other), "");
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
  const lines = files.map((file, index) => {
    writeFileSync(join(frameworks, announcementOf(file)), announcement(root, file, files[index - 1], framework));
    return `import "./.own-tests/${announcementOf(file)}";${registersItself ? `\nimport ${JSON.stringify(`./${file}`)};` : ""}`;
  });
  writeFileSync(join(frameworks, "canary.js"), canary(registersItself ? files.at(-1) : undefined));
  const source = `${first}import "./.own-tests/setup.js";\n${lines.join("\n")}\nimport "./.own-tests/canary.js";\nexport { ${REGISTRY_EXPORTS.join(", ")} } from "./.own-tests/registry.ts";\n`;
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
          resolve(JSON.parse(readFileSync(output, "utf8")));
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
 * Runs the files as one program in the lane \`run\`. Where that gives no result, each part runs on its own, so a file
 * that stops a whole program costs only itself.
 */
async function runInParts(files, run) {
  const isLate = performance.now() > TOTAL_LIMIT_MS;
  const outcome = isLate ? OUT_OF_TIME : await run(files);
  if (!outcome.failure || isLate || files.length === 1) return files.map((file) => ({ file, outcome }));
  const outcomes = [];
  for (const part of splitFiles(files, outcome.named)) outcomes.push(...(await runInParts(part, run)));
  return outcomes;
}

/**
 * Runs files as one program in Node. Their own runner has a process for each file, so a file whose tests hold only when
 * it is alone is disturbed by another one, by a changed prototype for example. That fails the program, which is halved.
 */
function nodeLane(run) {
  const alone = new Map();
  const runAlone = async (file) => {
    if (!alone.has(file)) alone.set(file, await run([file]));
    return alone.get(file);
  };
  const failures = (result, file) => resultOfFile(result, file).statuses.filter((status) => status !== true).length;
  return async (files) => {
    const result = files.length === 1 ? await runAlone(files[0]) : await run(files);
    if (result.fatal || files.length === 1) return { result, failure: result.fatal };
    for (const file of files) {
      const count = failures(result, file);
      if (count === 0) continue;
      const own = await runAlone(file);
      if (!own.fatal && failures(own, file) < count) return { result, failure: `${file} is disturbed by another file` };
    }
    return { result };
  };
}

export async function runOwnTests(name, { quiet = false, only = "", nativeOnly = false } = {}) {
  const log = quiet ? () => {} : (line) => process.stderr.write(`[own tests] ${line}\n`);
  const pin = PINS[name];
  const { root, version, testFiles, deferred, privateFiles } = await setupOwnTests(name, pin);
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
    });
  const inNode = nodeLane((files) => runInNode(program("node", files, REGISTRY_IN_NODE_SOURCE)));
  const native = await runInParts(selected, async (files) => {
    const outcome = await inNode(files);
    if (outcome.failure) log(`Node, ${namesOf(files)}: ${outcome.failure.slice(0, 400)}`);
    return outcome;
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
  // Where no test holds in Node, none counts.
  const isMeasured = ({ file }) => runs.get(file).result.native.statuses.includes(true);
  const measured = nativeOnly ? [] : native.filter(isMeasured);

  const programs = new Set();
  const compiled = [];
  // What Node could run together, js2 does too.
  for (const group of Map.groupBy(measured, ({ outcome }) => outcome).values())
    compiled.push(
      ...(await runInParts(
        group.map(({ file }) => file),
        async (files) => {
          const links = existsSync(join(root, ".own-tests", LINKS)) ? `import "./.own-tests/${LINKS}";\n` : "";
          const result = await compileProjectInWorker({
            generatedRoot: root,
            entryFile: basename(program("js2", files, REGISTRY_SOURCE, links)),
            files: {},
            timeoutMs: COMPILE_LIMIT_MS,
            // What the tests answer is measured here, not how fast: the passes for speed take most of a compile.
            workerEnv: { DOGFOOD_PLATFORM: "node", DOGFOOD_PRIVATE_FS: privateFiles, DOGFOOD_PREFER: "quick-build" },
          });
          const failure = failureOf(result);
          log(`js2, ${namesOf(files)}, ${result.compile.durationMs} ms: ${failure?.slice(0, 600) ?? "ran"}`);
          const isIn = ({ file }, test) => file !== undefined && resolve(root, file) === join(root, test);
          const errors = (result.compile?.errors ?? []).filter(({ severity }) => severity === "error");
          return { result, failure, named: files.filter((test) => errors.some((error) => isIn(error, test))) };
        },
      )),
    );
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
  const path = join(dirname(import.meta.dirname), "report", `own-tests-${name.replace("/", "__")}.json`);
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
      json: { type: "boolean" },
    },
  });
  for (const name of values.package ?? ownTestNames) {
    const report = await runOwnTests(name, { only: values.only, nativeOnly: values.native });
    if (values.json) console.log(JSON.stringify(report));
  }
}
