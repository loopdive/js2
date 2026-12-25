// eslint@10.0.3 upstream-suite dogfood harness.
//
// ESLint's npm tarball omits its tests. This harness checks out the immutable
// matching source tag, lifts every original body from the selected shared-
// utility units, and runs the same generated driver in Node and Wasm. CommonJS
// assertion and implementation requires are rebound: the implementation comes
// from the byte-verified published package and Chai/node:assert are represented
// by a deterministic assertion shim that both lanes share.

import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { setupEslint } from "./setup-eslint.mjs";
import { setupEslintUpstreamSuite } from "./setup-eslint-upstream-suite.mjs";
import {
  UPSTREAM_TEST_EXPORTS,
  UPSTREAM_TEST_SHIM,
  cliUpstreamHarness,
  compileAndRunUpstreamModule,
  createHarnessLogger,
  summarizeUpstreamRuns,
  writeUpstreamReport,
} from "./upstream-suite-runner.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_PATH = join(HERE, "report", "eslint-upstream-suite.json");
const GENERATED_ROOT = join(HERE, ".eslint-upstream-suite", "generated");

// Chai's and node:assert's `assert`, over the shared shim's assertions: callable, with methods.
const ASSERT_SHIM = String.raw`
function assert(value, message) { __qunitAssert.ok(value, message); }
assert.strictEqual = __qunitAssert.strictEqual;
assert.deepStrictEqual = __qunitAssert.deepEqual;
assert.isTrue = function (actual, message) { __qunitAssert.strictEqual(actual, true, message); };
assert.isFalse = function (actual, message) { __qunitAssert.strictEqual(actual, false, message); };
assert.throws = __qunitAssert.throws;
`;

function replaceExactlyOnce(source, needle, replacement, label) {
  const first = source.indexOf(needle);
  if (first < 0 || source.indexOf(needle, first + needle.length) >= 0) {
    throw new Error(`[dogfood] expected exactly one ${label} declaration in the pinned ESLint test`);
  }
  return source.slice(0, first) + replacement + source.slice(first + needle.length);
}

function removeAssertRequire(source, sourcePath) {
  const patterns = [
    /const \{ assert \} = require\((['"])(?:chai|node:assert)\1\);/,
    /const assert = require\((['"])(?:chai|node:assert)\1\)(?:\.assert)?;/,
  ];
  const matches = patterns.filter((pattern) => pattern.test(source));
  if (matches.length !== 1) {
    throw new Error(`[dogfood] expected one Chai/assert require in ${sourcePath}`);
  }
  return source.replace(matches[0], "");
}

function generatedDriverSource(
  upstreamSource,
  sourcePath,
  implementationSpecifier,
  implementationModule,
  implementationExports,
) {
  let testSource = removeAssertRequire(upstreamSource, sourcePath);
  const modulePath = implementationModule.replace(/\.js$/, "");
  const escapedModulePath = modulePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const implementationRequirePattern = new RegExp(
    `require\\((?:['"])\\.\\.\\/\\.\\.\\/\\.\\.\\/${escapedModulePath}(?:\\.js)?(?:['"])\\)`,
  );
  const declarationPattern = new RegExp(`(?:^|\\n)(const[\\s\\S]*?${implementationRequirePattern.source}\\s*;)`);
  const declarationMatch = testSource.match(declarationPattern);
  if (!declarationMatch) throw new Error(`[dogfood] implementation require not found in ${sourcePath}`);
  const declaration = declarationMatch[1];
  const namespaceBinding = declaration.trim().match(/^const\s+([A-Za-z_$][\w$]*)\s*=/)?.[1];
  if (namespaceBinding) {
    for (const name of implementationExports) {
      testSource = testSource.replace(new RegExp(`\\b${namespaceBinding}\\.${name}\\b`, "g"), name);
    }
  }
  // The generated driver imports the implementation as ESM above. Remove the
  // original CommonJS declaration in every form, including destructuring
  // (`const { foo } = require(...)`); leaving `= ;` behind makes the native
  // oracle fail before it can register any callbacks.
  testSource = replaceExactlyOnce(testSource, declaration, "", "implementation require");
  return [
    `import { ${implementationExports.join(", ")} } from ${JSON.stringify(implementationSpecifier)};`,
    UPSTREAM_TEST_SHIM,
    ASSERT_SHIM,
    testSource,
    UPSTREAM_TEST_EXPORTS,
  ].join("\n");
}

function relativeModuleSpecifier(fromDirectory, target) {
  let specifier = relative(fromDirectory, target).replaceAll("\\", "/");
  if (!specifier.startsWith(".")) specifier = `./${specifier}`;
  return specifier;
}

export async function runHarness({ quiet = false } = {}) {
  const log = createHarnessLogger({ quiet });
  const { pin: suitePin, testPaths } = setupEslintUpstreamSuite();
  const { root: implementationRoot, version } = setupEslint();
  const runs = [];

  log(`[dogfood] eslint@${version} upstream ${suitePin.tag} (${suitePin.commit.slice(0, 12)})`);
  for (const [index, file] of suitePin.testFiles.entries()) {
    const implementationModule = suitePin.implementationModules[file];
    const generatedPath = join(GENERATED_ROOT, file.replace(/\.js$/, ".ts"));
    const source = generatedDriverSource(
      readFileSync(testPaths[index], "utf-8"),
      file,
      relativeModuleSpecifier(dirname(generatedPath), join(implementationRoot, implementationModule)),
      implementationModule,
      suitePin.implementationExports[file],
    );
    const result = await compileAndRunUpstreamModule({
      generatedPath,
      source,
      workerEnv: { DOGFOOD_PLATFORM: "node" },
    });
    runs.push({ file, result });
    log(
      `[dogfood] ${file}: ${result.native.statuses.filter(Boolean).length}/${result.native.count} native; ` +
        `${result.wasm?.statuses.filter(Boolean).length ?? 0}/${result.native.count} Wasm`,
    );
  }

  const report = summarizeUpstreamRuns({
    name: `eslint@${version}`,
    pin: suitePin,
    testFiles: suitePin.testFiles,
    selectedFiles: suitePin.testFiles,
    runs,
  });
  report.upstreamSuite.scope = "five selected original shared-utility units; not ESLint's full test suite";
  writeUpstreamReport(REPORT_PATH, report);
  log(`[dogfood] ${report.summary.headline}`);
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) cliUpstreamHarness(runHarness);
