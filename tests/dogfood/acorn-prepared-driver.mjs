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

/** The pinned acorn: its dist text, that text's Script form, and the same file loaded in Node as the oracle. */
export async function pinnedAcorn() {
  const { entryModulePath, version } = setupAcorn();
  const module = readFileSync(entryModulePath, "utf8");
  return {
    version,
    module,
    script: scriptForm(module),
    oracle: await import(pathToFileURL(entryModulePath).href),
  };
}

const memberPath = (path, key) => (typeof key === "number" ? `${path}[${key}]` : `${path}.${key}`);

/**
 * The checks of one value, depth first in property order: every own field of every node, positions included. The
 * value rules are those of `ast-diff.mjs`: a RegExp or BigInt `value` is not compared itself, because the node's
 * `regex` and `bigint` fields carry it as strings.
 */
function* checksOf(value, path) {
  if (value === null || ["string", "number", "boolean", "undefined"].includes(typeof value)) {
    yield { path, expected: value === undefined ? "void 0" : JSON.stringify(value) };
  } else if (Array.isArray(value)) {
    yield { path: `${path}.length`, expected: String(value.length) };
    for (let index = 0; index < value.length; index++) yield* checksOf(value[index], memberPath(path, index));
  } else if (typeof value === "object" && !(value instanceof RegExp)) {
    for (const key of Object.keys(value)) yield* checksOf(value[key], memberPath(path, key));
  }
}

/**
 * The source text of `__astDigest(value)`: `{ count, hash }` of a value walked like `checksOf` walks it, `count` the
 * values folded and `hash` their 32-bit FNV-1a. A `count` mismatch means the tree's shape differs; a mismatch of
 * `hash` alone means a value differs. Each value folds a tag of its kind, so `null`, `undefined` and the primitives
 * stay distinct, and strings, keys and lengths fold length-prefixed, so no two walks share a fold. Numbers fold through
 * number-to-string, so a hash mismatch can come from the runtime's number formatting, not only from the parse; `-0`
 * folds apart from `0`, which number-to-string would merge.
 * A literal's `value` is skipped, key included, when its `regex` or `bigint` field carries it: a side without RegExp
 * or BigInt sets it to `null`, and recognising it by field needs no RegExp or BigInt on the compiled side. The text
 * uses only what the Prepared path serves: no `Math.imul`, so the FNV prime 2^24 + 2^8 + 0x93 multiplies as two
 * shifts and a product below 2^53. Node evaluates this same text: the sides share one digest.
 */
export const AST_DIGEST = `function __astDigest(root) {
  var count = 0, hash = 0x811c9dc5;
  function fold(text) {
    for (var i = 0; i < text.length; i++) {
      hash = (hash ^ text.charCodeAt(i)) >>> 0;
      hash = ((hash << 24) + (hash << 8) + hash * 0x93) >>> 0;
    }
  }
  function walk(value) {
    if (value === null) fold("n");
    else if (value === undefined) fold("u");
    else if (typeof value === "string") fold("s" + value.length + ":" + value);
    else if (typeof value === "number") fold(value === 0 && 1 / value < 0 ? "d-0;" : "d" + value + ";");
    else if (typeof value === "boolean") fold(value ? "t" : "f");
    else if (Array.isArray(value)) {
      fold("a" + value.length + ";");
      for (var i = 0; i < value.length; i++) walk(value[i]);
    } else if (typeof value === "object") {
      fold("o");
      var keys = Object.keys(value);
      for (var k = 0; k < keys.length; k++) {
        if (keys[k] === "value" && (value.regex !== undefined || value.bigint !== undefined)) continue;
        fold("k" + keys[k].length + ":" + keys[k]);
        walk(value[keys[k]]);
      }
      fold(";");
    } else return;
    count++;
  }
  walk(root);
  return { count: count, hash: hash };
}`;

/** `__astDigest` evaluated in Node. */
export const astDigest = new Function(`${AST_DIGEST}\nreturn __astDigest;`)();

/**
 * The digest checks of a parsed program: its root fields except `body`, `body.length`, and per top-level statement
 * the `count` and `hash` of its digest. `before` is the line a statement's first check needs: it digests the
 * statement once, into `digest[i]`.
 */
function* digestChecksOf(ast) {
  for (const key of Object.keys(ast)) if (key !== "body") yield* checksOf(ast[key], memberPath("ast", key));
  yield { path: "ast.body.length", expected: String(ast.body.length) };
  for (let index = 0; index < ast.body.length; index++) {
    const { count, hash } = astDigest(ast.body[index]);
    const path = `digest[${index}]`;
    yield { before: `${path} = __astDigest(ast.body[${index}]);`, path: `${path}.count`, expected: String(count) };
    yield { path: `${path}.hash`, expected: String(hash) };
  }
}

/** The checks of a parse's AST (`null` when it threw): one statement's fields, the digests, or every field. */
function astChecksOf(ast, { digest, statement }) {
  if (ast && statement !== undefined) return checksOf(ast.body[statement], `ast.body[${statement}]`);
  return ast && digest ? digestChecksOf(ast) : checksOf(ast, "ast");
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
 * `breakCheck` appends a check the oracle fails, to show that a completed run is not an empty one. `digest` checks a
 * valid input's statements by their digest (`AST_DIGEST`) instead of field by field, which keeps a large input's
 * driver small; a failing digest check names the first diverging top-level statement. `statement: i` checks only the
 * fields of a valid input's `ast.body[i]`: it narrows a failing `digest[i]` check without generating the input's
 * other per-field checks (the self-parse has 137,288).
 */
export function generateDriver(
  oracle,
  inputs,
  { limit = Infinity, breakCheck = false, digest = false, statement } = {},
) {
  const checks = [];
  const lines = digest ? [AST_DIGEST, "var ast, error, digest = [];"] : ["var ast, error;"];
  const emit = (input, { before, ...check }) => {
    if (checks.push({ input: input.name, ...check }) > limit) return;
    if (before) lines.push(before);
    lines.push(`if (${check.path} !== ${check.expected}) throw ${checks.length};`);
  };
  for (const input of inputs) {
    const call = `parse(${JSON.stringify(input.source)}, ${JSON.stringify(input.options)})`;
    lines.push(`ast = null; error = null; try { ast = ${call}; } catch (thrown) { error = thrown; }`);
    const outcome = outcomeOf(oracle, input);
    for (const check of astChecksOf(outcome.ast, { digest, statement })) emit(input, check);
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
