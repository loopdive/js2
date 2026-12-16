// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7696, umbrella #7684) Wall census of pinned acorn on the Prepared whole-program path, standalone.
//
// One compile of milestone M1's program (acorn as a Script plus a generated driver, `acorn-prepared-driver.mjs`),
// reported at the three levels the path can stop at:
//   1. the program-level refusal, when the compile fails;
//   2. the abort bodies: functions the path could not lower and replaced with a run-time abort;
//   3. how the run of the binary ends (zero imports; instantiation runs the whole Script).
//
// The path reports only its first program-level refusal. `--peel` rewrites every site of a named construct in a
// COPY of acorn to something the path accepts, so the walls behind that refusal can be measured before it is
// fixed. A peeled program is a measuring device: it is not acorn, and its run proves nothing about acorn.
//
// Invoke:  pnpm run dogfood:acorn-prepared [--form script|module] [--peel <name>[,<name>…]] [--statements <n>]
//                                          [--corpus] [--self-parse] [--fields] [--break] [--locate] [--json]
//   --form <f>        acorn as a Script (`script`, M1, the default) or as its dist module (`module`, M2, #7714)
//   --statements <n>  keep the first n top-level statements of acorn and drop the driver (compile-time scaling)
//   --corpus          also parse the files of tests/dogfood/corpus, each with the oracle's options for it
//   --self-parse      also parse acorn's own dist file (#7719)
//   --fields          check a valid input field by field instead of one digest per top-level statement (#7719);
//                     it multiplies the checks (the corpus: 373 → 4,798) and the compile, so use it to narrow only
//   --break           append one check the oracle fails: the run must then end in a throw
//   --locate          when the run fails, recompile with fewer checks until the failing one is named; a failing
//                     digest check is then narrowed to its field by the per-field checks of its one statement
// The exit code is 1 unless the program compiles without abort bodies and its run completes.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedAbortSites,
  requiredPreparedFailure,
} from "../../src/test262/test262-prepared-entry.ts";
import { CORPUS_DIR, sourceTypeFor } from "./acorn-corpus.mjs";
import { generateDriver, locateFailingCheck, pinnedAcorn } from "./acorn-prepared-driver.mjs";

/** The one option set every acorn compile on the Prepared path uses. */
export const PREPARED_OPTIONS = Object.freeze({
  fileName: "acorn.js",
  target: "standalone",
  skipSemanticDiagnostics: true,
  allowJs: true,
  wholeProgram: Object.freeze({ kind: "prepared-program-required", version: 1 }),
});

/** Every run parses these: one valid program, and one invalid one, for the `raise` path. */
export const BASE_INPUTS = Object.freeze([
  { name: "valid", source: "let x = 1", options: { ecmaVersion: 2022 } },
  { name: "invalid", source: "let x = ;", options: { ecmaVersion: 2022 } },
]);

/** The corpus files, with the options `acorn-corpus.mjs` gives the oracle for each. */
export function corpusInputs() {
  return readdirSync(CORPUS_DIR)
    .filter((file) => file.endsWith(".js"))
    .sort()
    .map((file) => ({
      name: `corpus/${file}`,
      source: readFileSync(join(CORPUS_DIR, file), "utf8"),
      options: { ecmaVersion: 2025, sourceType: sourceTypeFor(file) },
    }));
}

/** acorn's own dist file as an input: the self-parse, the acceptance input of #7684 M1. */
export function selfParseInput(acorn) {
  return { name: "self-parse", source: acorn.module, options: { ecmaVersion: 2025, sourceType: "module" } };
}

/** The compiled program's acorn: `script` for M1, `module` (the dist text with its export list) for M2. */
export function programForm(acorn, form) {
  if (form !== "script" && form !== "module") throw new Error(`unknown form "${form}"; known: script, module`);
  return acorn[form];
}

const isNewRegExp = (node) =>
  ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "RegExp";
const names = (node, name) => node.getText().includes(name);

/**
 * The peels: for a node, the text that replaces it, or `undefined` to leave it. Each names the wall of #7684 it
 * steps over. Add a row when a new program-level refusal hides the walls behind it; delete it when the wall is fixed.
 */
export const PEELS = Object.freeze({
  // A3: "RegExp literal has no provider".
  "regexp-literal": (node) => (node.kind === ts.SyntaxKind.RegularExpressionLiteral ? "(void 0)" : undefined),
  // A4: `unknown class "RegExp"`.
  "new-regexp": (node) => (isNewRegExp(node) ? "(void 0)" : undefined),
  // A5 and A6: `Native.method || (function…)` keeps the function, without the parentheses A6 refuses.
  "or-function": (node) =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
    ts.isParenthesizedExpression(node.right) &&
    ts.isFunctionExpression(node.right.expression)
      ? node.right.expression.getText()
      : undefined,
  // A7: the top-level `if (typeof Symbol !== "undefined") …` guard.
  "symbol-guard": (node) =>
    ts.isIfStatement(node) && ts.isSourceFile(node.parent) && names(node.expression, "typeof Symbol") ? "" : undefined,
});

/** `text` with every outermost site of each named peel replaced, and the number of sites per peel. */
export function peel(text, peelNames) {
  const sites = {};
  for (const name of peelNames) {
    const rewrite = PEELS[name];
    if (!rewrite) throw new Error(`unknown peel "${name}"; known: ${Object.keys(PEELS).join(", ")}`);
    const sourceFile = ts.createSourceFile("acorn.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const edits = [];
    const visit = (node) => {
      const replacement = rewrite(node);
      if (replacement === undefined) ts.forEachChild(node, visit);
      else edits.push({ start: node.getStart(sourceFile), end: node.end, replacement });
    };
    visit(sourceFile);
    for (const edit of edits.reverse()) text = text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);
    sites[name] = edits.length;
  }
  return { text, sites };
}

/** The first `count` top-level statements of `text`. */
export function leadingStatements(text, count) {
  const sourceFile = ts.createSourceFile("acorn.js", text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const last = sourceFile.statements[Math.min(count, sourceFile.statements.length) - 1];
  return last ? `${text.slice(0, last.end)}\n` : "";
}

/** A refusal with its names, quoted texts and numbers removed, so that sites of one wall group together. */
export function refusalFamily({ code, detail }) {
  const shape = detail
    .replace(/ in [\w$.<>-]+$|\s*\([\w$.<>-]+\)$/, "")
    .replace(/"[^"]*"|'[^']*'/g, "…")
    .replace(/\d+/g, "N");
  return `${code}: ${shape}`;
}

function countBy(rows, key) {
  const counts = new Map();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([family, count]) => ({ family, count }));
}

/** How a standalone binary's instantiation ends: the Script's whole run, driver included. */
export function runStandalone(binary) {
  const module = new WebAssembly.Module(binary);
  const imports = WebAssembly.Module.imports(module).length;
  try {
    new WebAssembly.Instance(module, {});
    return { imports, completed: true };
  } catch (error) {
    const frames = String(error?.stack ?? "")
      .split("\n")
      .slice(1, 5)
      .map((line) => line.trim().split(" ")[1]);
    return { imports, completed: false, error: `${error?.constructor?.name}: ${error?.message}`, frames };
  }
}

/** Compile `source` on the Prepared path and report every level it stops at. */
export async function census(source) {
  const started = performance.now();
  const result = await compile(source, PREPARED_OPTIONS);
  const seconds = Math.round((performance.now() - started) / 100) / 10;
  if (!result.success) {
    const failure = requiredPreparedFailure(result);
    const refusal = failure?.failure ?? failure ?? result.errors[0];
    return {
      seconds,
      compiled: false,
      refusal: { code: refusal.code ?? refusal.kind, detail: refusal.detail ?? refusal.message },
    };
  }
  const abortBodies = requiredPreparedAbortBodies(result) ?? [];
  const abortSites = requiredPreparedAbortSites(result) ?? [];
  return {
    seconds,
    compiled: true,
    binaryBytes: result.binary.length,
    abortBodies: { count: abortBodies.length, families: countBy(abortBodies, refusalFamily), rows: abortBodies },
    abortSites: {
      count: abortSites.length,
      families: countBy(abortSites, (site) => refusalFamily({ code: "abort", ...site })),
    },
    run: runStandalone(result.binary),
  };
}

/** A census in one line: the program-level refusal, else the abort-body families, else how the run ended. */
export function summary(found) {
  if (!found.compiled) return `REFUSED after ${found.seconds} s — ${found.refusal.code}: ${found.refusal.detail}`;
  const { abortBodies } = found;
  if (abortBodies.count > 0)
    return `abort bodies: ${abortBodies.families.map(({ family, count }) => `${count}× ${family}`).join("; ")}`;
  return runLine(found.run);
}

const runLine = (run) => (run.completed ? "run: completed" : `run: ${run.error} at ${run.frames.join(" < ")}`);

function print(report) {
  const { program, census: found } = report;
  console.log(
    `acorn ${program.version}, ${program.lines} lines, ${program.checks} checks, peels: ${JSON.stringify(program.peels)}`,
  );
  if (found.compiled) {
    console.log(`compiled in ${found.seconds} s, ${found.binaryBytes} bytes, ${found.run.imports} imports`);
    console.log(`abort sites: ${found.abortSites.count} (arms of dynamic operations; most are never taken)`);
  }
  console.log(summary(found));
  if (found.compiled && found.abortBodies.count > 0) console.log(runLine(found.run));
  if (report.failingCheck) console.log(`failing check: ${JSON.stringify(report.failingCheck)}`);
  if (report.failingField) console.log(`failing field: ${JSON.stringify(report.failingField)}`);
}

/** The check of `driver(limit)` that fails `acornText` plus the driver, found by bisecting over recompiles. */
async function failingCheckOf(acornText, driver) {
  const { checks } = driver();
  const completes = async (limit) => (await census(acornText + driver(limit).source)).run?.completed === true;
  const failing = await locateFailingCheck(completes, checks.length);
  return failing === 0 ? "the run fails before any check" : { number: failing, ...checks[failing - 1] };
}

async function main() {
  const { values } = parseArgs({
    options: {
      form: { type: "string", default: "script" },
      peel: { type: "string", default: "" },
      statements: { type: "string" },
      corpus: { type: "boolean", default: false },
      "self-parse": { type: "boolean", default: false },
      fields: { type: "boolean", default: false },
      break: { type: "boolean", default: false },
      locate: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
  });
  const acorn = await pinnedAcorn();
  const peeled = peel(programForm(acorn, values.form), values.peel ? values.peel.split(",") : []);
  const inputs = [
    ...BASE_INPUTS,
    ...(values.corpus ? corpusInputs() : []),
    ...(values["self-parse"] ? [selfParseInput(acorn)] : []),
  ];
  const driver = (limit) =>
    generateDriver(acorn.oracle, inputs, { limit, breakCheck: values.break, digest: !values.fields });
  const { checks } = driver();
  const source =
    values.statements === undefined
      ? peeled.text + driver().source
      : leadingStatements(peeled.text, Number(values.statements));
  const program = {
    version: acorn.version,
    lines: source.split("\n").length,
    peels: peeled.sites,
    checks: checks.length,
  };
  const report = { program, census: await census(source) };
  if (values.locate && values.statements === undefined && report.census.run?.completed === false) {
    report.failingCheck = await failingCheckOf(peeled.text, driver);
    // A digest check names a statement; the per-field checks of that one statement name the field.
    const statement = /^digest\[(\d+)\]/.exec(report.failingCheck.path ?? "")?.[1];
    if (statement !== undefined) {
      const [input] = inputs.filter(({ name }) => name === report.failingCheck.input);
      report.failingField = await failingCheckOf(peeled.text, (limit) =>
        generateDriver(acorn.oracle, [input], { limit, statement: Number(statement) }),
      );
    }
  }
  if (values.json) console.log(JSON.stringify(report, null, 1));
  else print(report);
  const { compiled, abortBodies, run } = report.census;
  if (!compiled || abortBodies.count > 0 || !run.completed) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
