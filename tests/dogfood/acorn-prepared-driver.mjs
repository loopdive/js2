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

/**
 * The checks of one AST value, depth first in property order. A RegExp or bigint `value` is skipped: the node's
 * `regex` and `bigint` fields carry the same information as strings.
 */
function* checksOf(value, path) {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    yield { path, expected: JSON.stringify(value) };
  } else if (Array.isArray(value)) {
    yield { path: `${path}.length`, expected: String(value.length) };
    for (let index = 0; index < value.length; index++) yield* checksOf(value[index], memberPath(path, index));
  } else if (typeof value === "object" && !(value instanceof RegExp)) {
    for (const key of Object.keys(value)) yield* checksOf(value[key], memberPath(path, key));
  }
}

/**
 * The driver for `input`: `checks[n - 1]` is what `throw n` reports. `breakCheck` appends one check the oracle's AST
 * fails, so a caller can show that a completed run is not an empty one.
 */
export function generateDriver(oracle, input, parseOptions, { breakCheck = false } = {}) {
  const checks = [...checksOf(oracle.parse(input, parseOptions), "ast")];
  if (breakCheck) checks.push({ path: "ast.type", expected: JSON.stringify("not a Program") });
  const lines = checks.map(({ path, expected }, index) => `if (${path} !== ${expected}) throw ${index + 1};`);
  const call = `var ast = parse(${JSON.stringify(input)}, ${JSON.stringify(parseOptions)});`;
  return { source: `${call}\n${lines.join("\n")}\n`, checks };
}
