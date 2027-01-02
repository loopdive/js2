// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#874) The ONE driver source every Octane lane consumes.
//
//   PRELUDE (declared-global shims) + base.js + <bench>.js (verbatim) + EPILOGUE
//
// The prelude only declares globals that Octane assigns as sloppy implicit
// globals (`alert = …` in base.js, `setupEngine = …` in crypto.js) or reads
// before declaring (`performance` in base.js). No benchmark body is edited.
// base.js's own `alert = function(s){ throw … }` override is kept on purpose: it
// turns deltablue's `alert("Chain test failed.")` into a thrown error.
//
// The epilogue walks `BenchmarkSuite.suites`, so multi-benchmark suites
// (crypto = Encrypt+Decrypt, earley-boyer = Earley+Boyer) run every part, as
// Octane does. Its only js2-specific syntax is `export`; `forScript()` strips it
// for the node / Porffor lanes.
import { readFileSync } from "node:fs";

import ts from "typescript";

import { SCRIPT_GLOBAL } from "../cold/script.mjs";
import { cachePath, MANIFEST } from "./fetch.mjs";

const BASE_PRELUDE = "var alert; var print = function () {}; var performance = { now: function () { return 0; } };";

// The JSDoc @param is load-bearing: raytrace's standalone compile failed on the
// implicit-any of a bare `reps`.
//
// Setup runs ONCE (lazily, inside the first call) and TearDown once at the end,
// exactly as Octane's RunStep does (ResetRNG → Setup → many runs → TearDown).
// Running Setup/TearDown around every call is wrong: box2d's TearDown sets
// `Box2D = null`, so a second call dies with "Cannot read properties of null".
const EPILOGUE = `
var __octane_ready = false;
/** @param {number} reps */
export function octane_run(reps) {
  var suites = BenchmarkSuite.suites;
  if (!__octane_ready) {
    BenchmarkSuite.ResetRNG();
    for (var s0 = 0; s0 < suites.length; s0++) {
      for (var b0 = 0; b0 < suites[s0].benchmarks.length; b0++) suites[s0].benchmarks[b0].Setup();
    }
    __octane_ready = true;
  }
  var count = 0;
  for (var s = 0; s < suites.length; s++) {
    var suite = suites[s];
    for (var b = 0; b < suite.benchmarks.length; b++) {
      var bench = suite.benchmarks[b];
      for (var r = 0; r < reps; r++) { bench.run(); count++; }
    }
  }
  return count;
}
export function octane_teardown() {
  var suites = BenchmarkSuite.suites;
  for (var s = 0; s < suites.length; s++) {
    for (var b = 0; b < suites[s].benchmarks.length; b++) suites[s].benchmarks[b].TearDown();
  }
  return 0;
}
`;

/**
 * Compiler options of every js2 lane. Octane sources are classic Scripts (sloppy mode): `inferModuleStrictArguments:
 * false` keeps the compiler from treating the driver as a strict module (#6937).
 */
const COMMON_OPTIONS = {
  allowJs: true,
  skipSemanticDiagnostics: true,
  validate: false,
  inferModuleStrictArguments: false,
};

/** IR-only: the Prepared whole-program path (the test262 `TEST262_COMPILER_PATH=ir` front door). */
const PREPARED_OPTIONS = {
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
};

/**
 * How js2 builds the program `bench`. One that gives texts to `eval` at run time names the globals which those read in
 * `runTimeCodeGlobals` (manifest.json). It is a module with sloppy code, since QuickJS, which runs the texts, sees of
 * the program only what is on its global object. The others keep an `eval` that no run reaches, and need no engine.
 * @param {string} bench
 */
export function buildOptions(bench) {
  const runsTexts = MANIFEST.benchmarks[bench].runTimeCodeGlobals !== undefined;
  const { inferModuleStrictArguments, ...ofModule } = COMMON_OPTIONS;
  return { runsTexts, options: { ...(runsTexts ? ofModule : COMMON_OPTIONS), ...PREPARED_OPTIONS } };
}

/** As in `src/shared/contracts/cjs-loader-abi.ts`, which the plain JavaScript lanes cannot load in Node 20. */
export const SLOPPY_DIRECTIVE = '"__cjs_sloppy";';

/** `source` as sloppy code of a module, whose names in `runTimeCodeGlobals` are also on its global object. */
export function sharingGlobals(source, { runTimeCodeGlobals: names }) {
  if (!names) return source;
  const shares = names.map((name) => `globalThis.${name} = ${name};`);
  return [SLOPPY_DIRECTIVE, source, ...shares].join("\n");
}

/** The exports with a number signature: the native lanes read no JSDoc type, and only a typed export is host-callable. */
const typedExports = (epilogue) =>
  epilogue
    .replace("octane_run(reps)", "octane_run(reps: number): number")
    .replace("octane_teardown()", "octane_teardown(): number");

/**
 * Leave out every top-level function that a later one of the same name replaces: the last one counts in a script
 * (§16.1.7), and in the module that the driver's `export` makes of it the second one is a SyntaxError.
 */
function withoutReplacedFunctions(source) {
  const file = ts.createSourceFile("driver.js", source, ts.ScriptTarget.Latest);
  const functions = file.statements.filter(ts.isFunctionDeclaration);
  const last = new Map(functions.map((declaration) => [declaration.name.text, declaration]));
  let kept = "";
  let end = 0;
  for (const declaration of functions) {
    if (last.get(declaration.name.text) === declaration) continue;
    // The semicolon keeps the statements around it apart.
    kept += `${source.slice(end, declaration.getStart(file))};`;
    end = declaration.end;
  }
  return kept + source.slice(end);
}

/**
 * Build the driver source for one benchmark.
 * @param {string} bench manifest benchmark key
 * @param {{ tamper?: boolean, typed?: boolean }} [opts] `typed` annotates the two exports, which makes the driver a
 *   TypeScript file (the `ir` lane). `tamper` appends the manifest's
 *   validation-breaking snippet (self-test: a validated bench must then report
 *   `wrong-result`, proving a wrong answer cannot score).
 * @returns {string}
 */
export function buildDriver(bench, opts = {}) {
  const meta = MANIFEST.benchmarks[bench];
  if (!meta) throw new Error(`unknown Octane benchmark: ${bench}`);
  const read = (f) => readFileSync(cachePath(f), "utf-8");
  const prelude = BASE_PRELUDE + meta.preludeVars.map((v) => ` var ${v};`).join("");
  const parts = [prelude, read("base.js"), ...meta.files.map(read)];
  if (opts.tamper) {
    if (!meta.tamper) throw new Error(`benchmark ${bench} has no tamper snippet in manifest.json`);
    parts.push(meta.tamper);
  }
  parts.push(opts.typed ? typedExports(EPILOGUE) : EPILOGUE);
  return sharingGlobals(withoutReplacedFunctions(parts.join("\n")), meta);
}

const withoutExports = (driver) => driver.replace(/^export function octane_/gm, "function octane_");

/** CommonJS form of a driver: sloppy code like its script form, with exports that a bundler knows (#11082). */
export const forCommonJs = (driver) => `${withoutExports(driver)}\nmodule.exports = { octane_run, octane_teardown };\n`;

/** Plain-script form of a driver (no `export`): its functions are in the global `SCRIPT_GLOBAL`, as a cold run needs. */
export function forScript(driver) {
  return `${withoutExports(driver)}\nglobalThis.${SCRIPT_GLOBAL} = { octane_run, octane_teardown };\n`;
}
