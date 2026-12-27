// TypeScript 5.9.3 original utility, scanner, core, path and semver units.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";

import { setupNpmCompatCatalogPackage } from "./npm-compat-catalog.mjs";
import { setupTypescriptUpstreamSuite } from "./setup-typescript-upstream-suite.mjs";
import {
  UPSTREAM_TEST_EXPORTS,
  UPSTREAM_TEST_SHIM,
  cliUpstreamHarness,
  compileAndRunUpstreamModule,
  summarizeUpstreamRuns,
  writeUpstreamReport,
} from "./upstream-suite-runner.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const GENERATED_ROOT = resolve(HERE, "..", "..", ".typescript-upstream-suite-generated");
const REPORT_PATH = join(HERE, "report", "typescript-upstream-suite.json");

function moduleSpecifier(fromDirectory, target) {
  let value = relative(fromDirectory, target).replace(/\\/g, "/");
  if (!value.startsWith(".")) value = `./${value}`;
  return value;
}

// Read declaration spans, preserving implementation bodies from the pinned release.
// Only function implementations enter the projection, never overload signatures.
function declarations(root, file, names) {
  const path = join(root, "src", file + ".ts");
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
  const remaining = new Set(names.split(/\s+/));
  const result = [];
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && !statement.body) continue;
    const binding = ts.isVariableStatement(statement) ? statement.declarationList.declarations[0].name : statement.name;
    if (binding && remaining.delete(binding.text)) result.push(statement.getText(source));
  }
  if (remaining.size) throw new Error(`Missing release declarations in ${file}: ${[...remaining].join(", ")}`);
  return result.join("\n");
}

// These modules import their helpers through the full compiler barrel. Supply
// the declarations below in its place, without rewriting the code under test.
function moduleBody(root, file) {
  const text = readFileSync(join(root, "src/compiler", file + ".ts"), "utf8");
  const [imports, body] = text.split('from "./_namespaces/ts.js";');
  if (!imports.startsWith("import {") || !body) throw new Error(`TypeScript imports changed in ${file}`);
  return body;
}

const debug = `const Debug = {
  assert(value, message) { if (!value) throw new Error(message || "Debug assertion failed"); },
  checkDefined(value, message) { if (value == null) throw new Error(message); return value; },
  assertNever(value) { throw new Error("Illegal value " + value); },
};`;

// One small implementation module per file keeps the unrelated compiler
// declarations out of each compile. Node runs the same tests against the
// unmodified npm package, independently of these projections.
function releaseSource(root, file) {
  const compiler = (module, names) => declarations(root, "compiler/" + module, names);
  const core = (names) => compiler("core", names);
  const comparison = () => compiler("corePublic", "Comparison");
  const characters = () => compiler("types", "CharacterCodes");
  switch (basename(file)) {
    case "base64.ts":
      // This file tests operation without a host. Pulling in Buffer here
      // needlessly compiles the Node library a second time.
      return [
        debug,
        compiler(
          "utilities",
          "getExpandedCharCodes base64Digits convertToBase64 getStringFromExpandedCharCodes base64decode",
        ),
      ].join("\n");
    case "convertToBase64.ts":
      // Compare against the Buffer call from the release's sys.ts, never
      // against another copy of convertToBase64.
      return [
        debug,
        compiler("utilities", "getExpandedCharCodes base64Digits convertToBase64"),
        'export const sys = { base64encode: input => Buffer.from(input).toString("base64") };',
      ].join("\n");
    case "comments.ts":
      return [
        debug,
        characters(),
        "export const SyntaxKind = { SingleLineCommentTrivia: 2, MultiLineCommentTrivia: 3 } as const;",
        compiler(
          "scanner",
          "isWhiteSpaceLike isWhiteSpaceSingleLine isLineBreak shebangTriviaRegex iterateCommentRanges reduceEachLeadingCommentRange appendCommentRange getLeadingCommentRanges getShebang",
        ),
      ].join("\n");
    case "parsePseudoBigInt.ts":
      return [debug, characters(), compiler("utilities", "parsePseudoBigInt")].join("\n");
    case "compilerCore.ts":
      return core(
        "hasOwnProperty equalOwnProperties equateValues createSet unorderedRemoveItemAt contains arrayFrom isArray",
      );
    case "paths.ts":
      return [
        debug,
        characters(),
        comparison(),
        core(
          "compareStringsCaseInsensitive compareStringsCaseSensitive compareValues compareComparableValues endsWith equateStringsCaseInsensitive equateStringsCaseSensitive getStringComparer identity equateValues lastOrUndefined some startsWith toLowerCase toFileNameLowerCase fileNameLowerCaseRegExp",
        ),
        moduleBody(root, "path"),
      ].join("\n");
    case "semver.ts":
      return [
        debug,
        comparison(),
        core("compareStringsCaseSensitive compareValues compareComparableValues emptyArray every isArray map some"),
        moduleBody(root, "semver"),
      ].join("\n");
    default:
      throw new Error(`Missing TypeScript implementation for ${file}`);
  }
}

// TypeScript calls assert as both a function and an object. True and false
// comparisons must stay strict. A merely truthy value fails assert.isTrue.
const assertions = `const assert = Object.assign((value, message) => __qunitAssert.ok(value, message), __qunitAssert, {
  isTrue(value, message) { __qunitAssert.strictEqual(value, true, message); },
  isFalse(value, message) { __qunitAssert.strictEqual(value, false, message); },
});`;

function testSource(root, file, implementation) {
  let source = readFileSync(file, "utf8").replace("../_namespaces/ts.js", implementation);
  if (basename(file) === "semver.ts") {
    // Use TypeScript's own table expansion and display names in the test
    // module so that its it() sees the same registration scope in both lanes.
    const theory = declarations(root, "harness/util", "theory formatTheoryDatum");
    source = source.replace(
      /import \* as Utils from "\.\.\/_namespaces\/Utils\.js";\s*import theory = Utils\.theory;/,
      () => theory,
    );
  }
  return `${UPSTREAM_TEST_SHIM}\n${assertions}\n${source}\n${UPSTREAM_TEST_EXPORTS}`;
}

// The shared summarizer walks the native registrations. An extra Wasm test
// (even a failed one) would otherwise be invisible. Keep the original data
// for diagnostics and fail the whole file when the two lists cannot be paired.
export function checkedTypescriptRun(result) {
  const { native, wasm } = result;
  if (!wasm || wasm.fatal || native.fatal) return result;
  const fail = (fatal) => ({ ...result, wasm: { ...wasm, fatal } });
  if (wasm.count !== native.count) {
    return fail(`TypeScript registered ${native.count} native tests but ${wasm.count} in Wasm`);
  }
  for (const [label, lane] of [
    ["native", native],
    ["Wasm", wasm],
  ]) {
    for (const key of ["names", "statuses"]) {
      if (!Array.isArray(lane[key]) || lane[key].length !== lane.count) {
        return fail(`TypeScript ${label} ${key} do not cover exactly ${lane.count} tests`);
      }
    }
  }
  for (let i = 0; i < native.count; ++i) {
    if (typeof native.names[i] !== "string" || wasm.names[i] !== native.names[i]) {
      return fail(`TypeScript test ${i} differs: native ${native.names[i]}, Wasm ${wasm.names[i]}`);
    }
  }
  return result;
}

export async function runHarness({ quiet = false } = {}) {
  const log = quiet ? () => {} : (...values) => console.log(...values);
  const suite = setupTypescriptUpstreamSuite();
  const release = setupNpmCompatCatalogPackage("typescript");
  if (release.version !== suite.pin.version) throw new Error("TypeScript unit and package versions differ");
  mkdirSync(GENERATED_ROOT, { recursive: true });
  const runs = [];

  log(`[dogfood] typescript@${suite.pin.version} upstream ${suite.pin.tag} (${suite.pin.commit.slice(0, 12)})`);
  for (const filePath of suite.selectedPaths) {
    const file = suite.relativePath(filePath);
    const generatedPath = join(GENERATED_ROOT, file);
    const projectionPath = join(GENERATED_ROOT, basename(file));
    writeFileSync(projectionPath, releaseSource(suite.root, file));
    const sourceFor = (path) => testSource(suite.root, filePath, moduleSpecifier(dirname(generatedPath), path));
    const result = checkedTypescriptRun(
      await compileAndRunUpstreamModule({
        generatedPath,
        source: sourceFor(projectionPath),
        nativeSource: sourceFor(release.entryModulePath),
        timeoutMs: 240_000,
        workerEnv: { DOGFOOD_PLATFORM: "node" },
      }),
    );
    runs.push({ file, result });
    if (result.wasm?.fatal) log(`[dogfood] ${file}: ${result.wasm.fatal}`);
    log(
      `[dogfood] ${file}: ${result.native.statuses.filter(Boolean).length}/${result.native.count} native; ` +
        `${result.wasm?.statuses.filter(Boolean).length ?? 0}/${result.native.count} Wasm`,
    );
  }

  const report = summarizeUpstreamRuns({
    name: `typescript@${suite.pin.version}`,
    pin: suite.pin,
    testFiles: suite.testFiles,
    selectedFiles: suite.pin.selectedFiles,
    runs,
  });
  writeUpstreamReport(REPORT_PATH, report);
  log(`[dogfood] ${report.summary.headline}; ${report.extraction.filesDeferred} upstream files explicitly deferred`);
  log(`[dogfood] report → ${REPORT_PATH}`);
  return report;
}

/**
 * TypeScript's adapter is an intentionally pinned slice, so its CLI can be a
 * strict gate: every selected callback must be native-compatible, every
 * generated module must validate, and every admitted callback must pass in
 * Wasm. Keep the positive floors here so an empty/partially extracted run
 * cannot look like an all-green result.
 */
export function typescriptUpstreamReportSucceeded(report) {
  const selected = report?.upstreamSuite?.selectedFiles;
  const details = report?.compile?.details;
  if (!Array.isArray(selected) || !Array.isArray(details)) return false;
  const measured = new Set(details.map((detail) => detail?.file));
  const registered = report?.extraction?.testsRegistered ?? 0;
  const scored = report?.results?.scored ?? 0;
  const modules = report?.compile?.modules ?? 0;
  return (
    selected.length === 7 &&
    new Set(selected).size === selected.length &&
    report.extraction?.filesWithoutResult === 0 &&
    details.length === selected.length &&
    selected.every((file) => measured.has(file)) &&
    details.every(
      (detail) =>
        detail.success === true &&
        detail.validates === true &&
        detail.nativeError === null &&
        detail.runtimeError === null,
    ) &&
    registered === 731 &&
    report.extraction.nativePassed === registered &&
    report.extraction.nativeFailed === 0 &&
    modules === selected.length &&
    report.compile.succeeded === modules &&
    report.compile.validated === modules &&
    scored === registered &&
    report.results.passed === scored &&
    report.results.failed === 0 &&
    report.results.runtimeFailed === 0
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  cliUpstreamHarness(runHarness, { reportSucceeded: typescriptUpstreamReportSucceeded });
}
