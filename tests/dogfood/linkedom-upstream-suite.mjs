// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// LinkeDOM's test/index.js requires each file as a single unit. Keep each
// test with the build whose private modules it uses.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { commonjsBindings, commonjsFiles, withCommonjsPackage } from "./linkedom-commonjs.mjs";
import { setupNpmCompatCatalogPackage } from "./npm-compat-catalog.mjs";
import { setupNpmCompatUpstreamSource } from "./npm-compat-upstream-sources.mjs";
import {
  UPSTREAM_TEST_EXPORTS,
  UPSTREAM_TEST_SHIM,
  cliUpstreamHarness,
  compileAndRunUpstreamModule,
  summarizeUpstreamRuns,
  writeUpstreamReport,
} from "./upstream-suite-runner.mjs";

// test/assert.js uses Object.is and exits the process on a mismatch. Remember
// failure outside the body so a test's own try/catch cannot mask an assertion.
const register = `
function linkedomUnit(file, required, body) {
  it(file, () => {
    let count = 0;
    let failure = "";
    const completion = body((actual, expected, message) => {
      count++;
      if (!Object.is(actual, expected)) {
        failure = message || "assertion " + count + " failed";
        throw new Error(failure);
      }
    });
    function check() {
      if (failure || !count) throw new Error(failure || "no assertions");
      if (required && count !== required) throw new Error("Expected " + required + " assertions, got " + count);
    }
    if (completion !== undefined) return completion.then(check);
    check();
  });
}`;

// The original CommonJS test leaves an assignment to node undeclared and
// registers three promise callbacks before and after the matching defines.
// Keep their order, then wait for the assertions in all three callbacks.
function collectDefinitions(source) {
  const pending = [];
  const body = source.replace(/^customElements\.whenDefined\(/gm, () => {
    const name = `definition${pending.length}`;
    pending.push(name);
    return `const ${name} = customElements.whenDefined(`;
  });
  if (pending.length !== 3) throw new Error("Expected three LinkeDOM whenDefined callbacks");
  return `let node;\n${body}\nreturn Promise.all([${pending.join(", ")}]);`;
}

function unit({ file, source, required = 0 }) {
  let body = source
    .replace(/^const assert = require\('\.\.\/assert\.js'\)\.for\('[^']+'\);$/m, "")
    .replace("global[Symbol.for('linkedom')]", "linkedom");
  if (body.includes("require(") || !body.includes("= linkedom;") || !body.includes("assert("))
    throw new Error(`Unexpected LinkeDOM test dependencies in ${file}`);

  // Pinned 0.18.15 assertion counts from test/assert.js, including late delivery.
  if (file === "test/interface/custom-element-registry.js") {
    body = collectDefinitions(body);
    required = 34;
  } else if (file === "test/interface/mutation-observer.js") {
    const start = /^\(async \(\) => \{$/m;
    if (!start.test(body)) throw new Error("Expected the LinkeDOM mutation observer async test");
    body = body.replace(start, "return $&");
    required = 13;
  }
  return `linkedomUnit(${JSON.stringify(file)}, ${required}, (assert) => {\n${body}\n});`;
}

export function linkedomUnits(files) {
  return [register, ...files.map(unit)].join("\n");
}

/** Preserve the callback index in both lanes. The shared runner checks the name before scoring. */
function one(run, index) {
  if (!run || run.fatal) return run;
  const slice = (items) => items?.slice(index, index + 1);
  const statuses = slice(run.statuses);
  return { count: statuses.length, names: slice(run.names), statuses, errors: slice(run.errors) };
}

async function runProgram(directory, filename, { imports, units }) {
  const source = [imports, UPSTREAM_TEST_SHIM, linkedomUnits(units), UPSTREAM_TEST_EXPORTS].join("\n");
  const generatedPath = join(directory, filename);
  const result = await compileAndRunUpstreamModule({ generatedPath, source, timeoutMs: 300_000 });
  const runs = units.map(({ file }, index) => {
    if (!result.native.fatal && result.native.names[index] !== file) throw new Error(`Missing LinkeDOM unit ${file}`);
    const native = one(result.native, index);
    const wasm = one(result.wasm, index);
    return { file, result: { native, wasm, compile: result.compile } };
  });
  return { file: filename, result, runs };
}

export async function runHarness({ quiet = false } = {}) {
  const setup = setupNpmCompatCatalogPackage("linkedom");
  const { root, pin, testFiles } = setupNpmCompatUpstreamSource("linkedom");
  const files = testFiles.map((file) => ({ file, source: readFileSync(join(root, file), "utf8") }));
  const commonjs = commonjsBindings(files.filter(({ file }) => commonjsFiles.has(file)));
  const worker = {
    imports: `import * as linkedom from "./${setup.pin.entryModule}";`,
    units: files.filter(({ file }) => !commonjsFiles.has(file)),
  };
  const programs = [
    await runProgram(setup.root, "units.ts", worker),
    await withCommonjsPackage(setup, root, (dir) => runProgram(dir, "commonjs.ts", commonjs)),
  ];
  const report = summarizeUpstreamRuns({
    name: `linkedom@${setup.version}`,
    pin: { ...pin, registrationSites: testFiles.length, selectedRegistrationSites: testFiles.length },
    testFiles,
    selectedFiles: testFiles,
    runs: programs.flatMap(({ runs }) => runs),
    programs,
  });
  writeUpstreamReport(join(import.meta.dirname, "report", "linkedom-upstream-suite.json"), report);
  if (!quiet) console.log(report.summary.headline);
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) cliUpstreamHarness(runHarness);
