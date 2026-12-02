// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7696, umbrella #7684) The program milestone M1 compiles: pinned acorn as a Script, followed by a driver that
// parses one input and checks the AST against node-acorn's.
//
// No AST crosses the Wasm boundary. The checks are generated here, on the Node side, from the oracle's AST, as
// one `if (<path> !== <literal>) throw <n>;` per primitive field. The compiled program's only observable result is
// whether it completes, so a standalone binary with zero imports is enough to carry the comparison.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { setupAcorn } from "./setup-acorn.mjs";

/** acorn's dist module without its export declarations: every top-level `var` and function is a Script global. */
export function scriptForm(moduleText) {
  const sourceFile = ts.createSourceFile("acorn.mjs", moduleText, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  let text = moduleText;
  for (const statement of [...sourceFile.statements].reverse()) {
    if (ts.isImportDeclaration(statement))
      throw new Error("[dogfood] acorn's dist module is expected to import nothing");
    if (ts.isExportDeclaration(statement))
      text = text.slice(0, statement.getStart(sourceFile)) + text.slice(statement.end);
    else if (
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      throw new Error("[dogfood] acorn's dist module is expected to export through one export list");
  }
  return text;
}

/** The pinned acorn: its Script form and the same file loaded in Node as the oracle. */
export async function pinnedAcorn() {
  const { entryModulePath, version } = setupAcorn();
  return {
    version,
    script: scriptForm(readFileSync(entryModulePath, "utf8")),
    oracle: await import(pathToFileURL(entryModulePath).href),
  };
}

const memberPath = (path, key) => (typeof key === "number" ? `${path}[${key}]` : `${path}.${key}`);

/** A primitive as source text. `JSON.stringify` would print a non-finite number (`1e400`) as `null`. */
function literal(value) {
  if (value === undefined) return "void 0";
  if (typeof value === "number" && !Number.isFinite(value)) return value > 0 ? "(1/0)" : "(-1/0)";
  return JSON.stringify(value);
}

/**
 * The checks of one value, depth first in property order: every own field the oracle's node has, positions and
 * `undefined`-valued fields included. The value rules are those of `ast-diff.mjs`: a RegExp or BigInt `value` is not
 * compared itself, because the node's `regex` and `bigint` fields carry it as strings.
 *
 * Unlike `ast-diff.mjs`, a field the compiled parser adds to a node goes unseen: seeing it needs the node's key list
 * inside the binary (`Object.keys`), which would make the driver depend on one more mechanism than acorn does.
 */
function* checksOf(value, path) {
  if (value === null || ["string", "number", "boolean", "undefined"].includes(typeof value)) {
    yield { path, expected: literal(value) };
  } else if (Array.isArray(value)) {
    yield { path: `${path}.length`, expected: String(value.length) };
    for (let index = 0; index < value.length; index++) yield* checksOf(value[index], memberPath(path, index));
  } else if (typeof value === "object" && !(value instanceof RegExp)) {
    for (const key of Object.keys(value)) yield* checksOf(value[key], memberPath(path, key));
  }
}

/** What `parse` did with an input: its AST, or the fields of the SyntaxError `raise` threw. */
function outcomeOf(oracle, { source, options }) {
  try {
    return { ast: oracle.parse(source, options), error: null };
  } catch (error) {
    const { name, message, pos, loc, raisedAt } = error;
    return { ast: null, error: { name, message, pos, loc: { ...loc }, raisedAt } };
  }
}

/**
 * The driver for `inputs` (`{ name, source, options }` each, a valid or an invalid program): `checks[n - 1]` is what
 * `throw n` reports. `limit` keeps only the first checks, which is how a caller bisects to the failing one;
 * `breakCheck` appends a check the oracle fails, to show that a completed run is not an empty one.
 */
export function generateDriver(oracle, inputs, { limit = Infinity, breakCheck = false } = {}) {
  const checks = [];
  const lines = ["var ast, error;"];
  const emit = (input, check) => {
    if (checks.push({ input: input.name, ...check }) <= limit)
      lines.push(`if (${check.path} !== ${check.expected}) throw ${checks.length};`);
  };
  for (const input of inputs) {
    const call = `parse(${JSON.stringify(input.source)}, ${JSON.stringify(input.options)})`;
    lines.push(`ast = null; error = null; try { ast = ${call}; } catch (thrown) { error = thrown; }`);
    const outcome = outcomeOf(oracle, input);
    for (const check of checksOf(outcome.ast, "ast")) emit(input, check);
    for (const check of checksOf(outcome.error, "error")) emit(input, check);
  }
  if (breakCheck) emit(inputs[0], { path: "typeof parse", expected: JSON.stringify("not a function") });
  return { source: `${lines.join("\n")}\n`, checks };
}

/**
 * The first check (1-based) whose presence makes the run fail, or 0 when the run fails with no check at all.
 * `completes(limit)` runs the program with the first `limit` checks. A run cannot name the check it threw: an
 * uncaught `throw <n>` reaches the host as an opaque `WebAssembly.Exception`.
 */
export async function locateFailingCheck(completes, total) {
  if (!(await completes(0))) return 0;
  let passing = 0;
  let failing = total;
  while (failing - passing > 1) {
    const middle = (passing + failing) >> 1;
    if (await completes(middle)) passing = middle;
    else failing = middle;
  }
  return failing;
}
