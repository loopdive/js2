// jsdom 30.0.1 original VirtualConsole and JSDOMDispatcher tests against the pinned npm tarball.

import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

import { setupJsdomUpstreamSuite } from "./setup-jsdom-upstream-suite.mjs";
import { setupNpmCompatCatalogPackage } from "./npm-compat-catalog.mjs";
import {
  UPSTREAM_TEST_EXPORTS,
  UPSTREAM_TEST_SHIM,
  cliUpstreamHarness,
  compileAndRunUpstreamModule,
  runUpstreamFile,
  summarizeUpstreamRuns,
  writeUpstreamReport,
} from "./upstream-suite-runner.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const GENERATED_ROOT = resolve(HERE, "..", "..", ".jsdom-upstream-suite-generated");
const REPORT_PATH = join(HERE, "report", "jsdom-upstream-suite.json");

function moduleSpecifier(fromDirectory, target) {
  let value = relative(fromDirectory, target).replace(/\\/g, "/");
  if (!value.startsWith(".")) value = `./${value}`;
  return value;
}

function extractSelectedTests(source, filePath, selectedNames) {
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const selected = new Map();
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "it" &&
      node.arguments.length >= 2 &&
      (ts.isStringLiteral(node.arguments[0]) || ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))
    ) {
      const name = node.arguments[0].text;
      if (selectedNames.includes(name)) selected.set(name, node.getText(sourceFile));
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  const missing = selectedNames.filter((name) => !selected.has(name));
  if (missing.length > 0)
    throw new Error(`[dogfood] jsdom selected tests missing from pinned source: ${missing.join(", ")}`);
  return selectedNames.map((name) => selected.get(name)).join("\n");
}

function transformVirtualConsole(source, filePath, generatedPath, packageRoot, selectedNames) {
  const implementationPath = join(packageRoot, "package", "lib", "jsdom", "virtual-console.js");
  const callbacks = extractSelectedTests(source, filePath, selectedNames);
  const assertionShim = String.raw`
const assert = {
  equal(actual, expected, message) {
    if (actual != expected) __upstreamFail(message || "assert.equal mismatch");
  },
  deepEqual(actual, expected, message) {
    if (!__upstreamSame(actual, expected)) __upstreamFail(message || "assert.deepEqual mismatch");
  },
  throws(body, expected) {
    if (!__upstreamThrownMatches(__upstreamThrown(body), expected)) __upstreamFail("assert.throws mismatch");
  },
};`;
  return `import VirtualConsole from ${JSON.stringify(moduleSpecifier(dirname(generatedPath), implementationPath))};\n${assertionShim}\n${callbacks}`;
}

// Keep the entire describe block and both helpers, including the upstream mock
// transport. Only the test prelude and path to the published package change.
function transformDispatcher(source) {
  const start = source.indexOf('const toughCookie = require("tough-cookie");');
  const implementation = 'require("../../lib/jsdom/browser/resources/jsdom-dispatcher.js")';
  if (start < 0 || !source.slice(start).includes(implementation))
    throw new Error("[dogfood] jsdom dispatcher imports changed in the pinned source");
  // The standalone assert shim also exports loose equal/deepEqual. Bind the
  // strict functions explicitly to match the upstream node:assert/strict.
  return `import { strictEqual, deepStrictEqual, ok } from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const assert = { equal: strictEqual, deepEqual: deepStrictEqual, ok };
${source.slice(start).replace(implementation, implementation.replace("../../lib/", "../../package/lib/"))}`;
}

const DISPATCHER = "test/api/resources-dispatcher.js";

function compileTimeout(file) {
  return file === DISPATCHER ? 900_000 : 240_000;
}

export function jsdomProgram(suite, filePath, packageRoot) {
  const file = suite.relativePath(filePath);
  const input = readFileSync(filePath, "utf-8");
  const dispatcher = file === DISPATCHER;
  // A sibling of package/ resolves tough-cookie from jsdom's own dependency directory.
  const generatedPath = join(dispatcher ? packageRoot : GENERATED_ROOT, file.replace(/\.js$/, ".ts"));
  const transformed = dispatcher
    ? transformDispatcher(input)
    : transformVirtualConsole(input, filePath, generatedPath, packageRoot, suite.pin.virtualConsoleTests);
  return {
    generatedPath,
    source: `${UPSTREAM_TEST_SHIM}\n${transformed}\n${UPSTREAM_TEST_EXPORTS}`,
    workerEnv: dispatcher ? { DOGFOOD_PLATFORM: "node" } : undefined,
    // Loading the real dispatcher also loads the complete HTTP implementation.
    privateFs: dispatcher,
    largeGraph: dispatcher,
    timeoutMs: compileTimeout(file),
  };
}

export async function runHarness({ quiet = false } = {}) {
  const log = quiet ? () => {} : (...values) => console.log(...values);
  const packageSetup = setupNpmCompatCatalogPackage("jsdom");
  const suite = setupJsdomUpstreamSuite();
  const runs = [];

  log(`[dogfood] jsdom@${packageSetup.version} upstream ${suite.pin.tag} (${suite.pin.commit.slice(0, 12)})`);
  for (const filePath of suite.selectedPaths) {
    const file = suite.relativePath(filePath);
    const run = await runUpstreamFile(
      file,
      () => compileAndRunUpstreamModule(jsdomProgram(suite, filePath, packageSetup.root)),
      { timeoutMs: compileTimeout(file) + 30_000 },
    );
    runs.push(run);
    const { result } = run;
    log(
      `[dogfood] ${file}: ${result.native.statuses.filter(Boolean).length}/${result.native.count} native; ` +
        `${result.wasm?.statuses.filter(Boolean).length ?? 0}/${result.native.count} Wasm`,
    );
  }

  const report = summarizeUpstreamRuns({
    name: `jsdom@${packageSetup.version}`,
    pin: suite.pin,
    testFiles: suite.testFiles,
    selectedFiles: suite.pin.selectedFiles,
    runs,
  });
  report.extraction.callbacksSelected = suite.pin.selectedRegistrationSites;
  report.extraction.callbacksDeferred = report.extraction.deferredRegistrations;
  writeUpstreamReport(REPORT_PATH, report);
  log(`[dogfood] ${report.summary.headline}; ${report.extraction.callbacksDeferred} upstream registrations deferred`);
  log(`[dogfood] report → ${REPORT_PATH}`);
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) cliUpstreamHarness(runHarness);
