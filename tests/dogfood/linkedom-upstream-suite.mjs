// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// LinkeDOM's test/index.js requires each file as a single unit. Use the public worker
// build once for the synchronous units that need no private CommonJS modules.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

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

const deferred = new Set([
  "test/html/classes.js", // private MIME symbol
  "test/html/document.js", // private DocumentFragment implementation
  "test/interface/custom-element-registry.js", // whenDefined callbacks
  "test/interface/mutation-observer.js", // asynchronous delivery
]);

// test/assert.js uses Object.is and exits the process on a mismatch. Remember
// failure outside the body so a test's own try/catch cannot mask an assertion.
const register = `
function linkedomUnit(file, body) {
  it(file, () => {
    let count = 0;
    let failure = "";
    body((actual, expected, message) => {
      count++;
      if (!Object.is(actual, expected)) {
        failure = message || "assertion " + count + " failed";
        throw new Error(failure);
      }
    });
    if (failure || !count) throw new Error(failure || "no assertions");
  });
}`;

function unit(root, file) {
  const source = readFileSync(join(root, file), "utf8");
  const body = source
    .replace(/^const assert = require\('\.\.\/assert\.js'\)\.for\('[^']+'\);$/m, "")
    .replace("global[Symbol.for('linkedom')]", "linkedom");
  if (body.includes("require(") || !body.includes("= linkedom;") || !body.includes("assert("))
    throw new Error(`Unexpected LinkeDOM test dependencies in ${file}`);
  return `linkedomUnit(${JSON.stringify(file)}, (assert) => {\n${body}\n});`;
}

/** Preserve the callback index in both lanes. The shared runner checks the name before scoring. */
function one(run, index) {
  if (!run || run.fatal) return run;
  const slice = (items) => items?.slice(index, index + 1);
  const statuses = slice(run.statuses);
  return { count: statuses.length, names: slice(run.names), statuses, errors: slice(run.errors) };
}

export async function runHarness({ quiet = false } = {}) {
  const setup = setupNpmCompatCatalogPackage("linkedom");
  const { root, pin, testFiles } = setupNpmCompatUpstreamSource("linkedom");
  const selectedFiles = testFiles.filter((file) => !deferred.has(file));
  const source = [
    `import * as linkedom from "./${setup.pin.entryModule}";`,
    UPSTREAM_TEST_SHIM,
    register,
    ...selectedFiles.map((file) => unit(root, file)),
    UPSTREAM_TEST_EXPORTS,
  ].join("\n");
  const generatedPath = join(setup.root, "units.ts");
  const result = await compileAndRunUpstreamModule({ generatedPath, source, timeoutMs: 300_000 });
  const runs = selectedFiles.map((file, index) => {
    if (!result.native.fatal && result.native.names[index] !== file) throw new Error(`Missing LinkeDOM unit ${file}`);
    const native = one(result.native, index);
    const wasm = one(result.wasm, index);
    return { file, result: { native, wasm, compile: result.compile } };
  });
  const report = summarizeUpstreamRuns({
    name: `linkedom@${setup.version}`,
    pin: { ...pin, registrationSites: testFiles.length, selectedRegistrationSites: selectedFiles.length },
    testFiles,
    selectedFiles,
    runs,
    programs: [{ file: "units.ts", result }],
  });
  writeUpstreamReport(join(import.meta.dirname, "report", "linkedom-upstream-suite.json"), report);
  if (!quiet) console.log(report.summary.headline);
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) cliUpstreamHarness(runHarness);
