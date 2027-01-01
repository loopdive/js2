// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Standalone `process.env` branch fold for the project resolver (#6663).
//
// A `--target standalone` module has no host `process`: codegen lowers every
// `process.env` read to a fresh, empty plain object (property-access-dispatch
// `__new_plain_object`, the react/redux NODE_ENV gate). So in that target
// `process.env.NODE_ENV` is `undefined` at run time, deterministically.
//
// The CommonJS entry of a large share of npm packages selects its build with a
// top-level
//
//     if (process.env.NODE_ENV === 'production') {
//       module.exports = require('./cjs/pkg.production.js');
//     } else {
//       module.exports = require('./cjs/pkg.development.js');
//     }
//
// Neither `require` is a top-level declaration, so `rewriteCjsRequire` cannot
// turn it into an import and `resolveAllImports` never adds either file to the
// graph. The compile succeeds and module init then calls an unbound `require`:
// `ReferenceError: require is not defined`, surfaced by the npm-compat harness
// as "uncaught Wasm-GC exception (non-stringifiable payload)" (react).
//
// A program that has a `process` (a WASI command, or one made for Node) keeps
// its reads of all names but NODE_ENV (#9816).
//
// This pass resolves such an `if` statically, using the value the standalone
// program would observe (or an explicit `define` entry), and keeps
// only the taken arm. The taken arm's `module.exports = require(...)` is then an
// ordinary top-level statement the existing CJS rewrite links statically.
//
// Positions are preserved exactly: removed text is overwritten with spaces and
// every newline is kept, so no PositionMap is needed downstream.
//
// The fold is deliberately narrow; anything it cannot prove is left alone:
//   - only statements at the top level of the file (evaluated once, at init);
//   - the file must not bind `process` itself (declaration or import);
//   - the condition may only combine `process.env.NAME` / `process.env["NAME"]`
//     reads and string literals with `===`, `!==`, `==`, `!=`, `!`, `&&`, `||`
//     and parentheses — all side-effect free here;
//   - the dropped arm must not declare a `var` or a function (both would
//     outlive the arm and change the module scope);
//   - the kept block is unwrapped only when it declares no lexical binding.

import { resolvesToSourceBinding } from "../../ir/analysis/ast-scope.js";
import { isMemberName } from "../library/module-names.js";
import { isDeleteOperand, isStoreTarget, stripParens } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

const PROCESS_ENV_RE = /\bprocess\s*\.\s*env\b/;

/**
 * What is known of the names that no `define` gives: that they have no value, or nothing, where the environment comes
 * from outside or the program changes it.
 */
export type OtherNames = "absent" | "unknown";

/** `undefined` = the read is not provable; otherwise the observed value. */
type EnvValue = { value: string | undefined } | null;

/**
 * The name by which packages choose between their builds. Without a `define` it is absent in every file, also where others
 * are unknown: which builds a program holds is settled when it is compiled, as a bundler does it, and a build that reads
 * the name again must see what its selector saw.
 */
const BUILD_NAME = "NODE_ENV";

type Defines = Readonly<Record<string, string>>;

/**
 * What a `process.env.NAME` read gives; `null` for any other expression, for a `process` the file binds itself and for
 * a `define` that is no string.
 */
function envValue(expr: ts.Expression, define: Defines | undefined, others: OtherNames): EnvValue {
  const read = processEnvRead(expr);
  if (read === undefined || resolvesToSourceBinding(read.process)) return null;
  const defined = define?.[`process.env.${read.name}`];
  if (defined === undefined) return others === "absent" || read.name === BUILD_NAME ? { value: undefined } : null;
  const literal = parseStringLiteral(defined);
  return literal === null ? null : { value: literal };
}

/** Whether a condition of `process.env` reads and strings holds, where `envOf` gives the value of each read. */
function evaluate(expr: ts.Expression, envOf: (read: ts.Expression) => EnvValue): boolean | undefined {
  const operand = (side: ts.Expression): EnvValue => {
    const inner = stripParens(side);
    if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) return { value: inner.text };
    return envOf(inner);
  };
  const e = stripParens(expr);
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = evaluate(e.operand, envOf);
    return inner === undefined ? undefined : !inner;
  }
  if (!ts.isBinaryExpression(e)) return undefined;
  const op = e.operatorToken.kind;
  if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
    const left = evaluate(e.left, envOf);
    const right = evaluate(e.right, envOf);
    if (left === undefined || right === undefined) return undefined;
    return op === ts.SyntaxKind.AmpersandAmpersandToken ? left && right : left || right;
  }
  const equal =
    op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken
      ? true
      : op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken
        ? false
        : undefined;
  if (equal === undefined) return undefined;
  // At least one side must be an env read; `"a" === "b"` is not ours to fold.
  if (processEnvRead(stripParens(e.left)) === undefined && processEnvRead(stripParens(e.right)) === undefined) {
    return undefined;
  }
  const left = operand(e.left);
  const right = operand(e.right);
  if (left === null || right === null) return undefined;
  // Both operands are string-or-undefined, so `==` and `===` agree.
  return (left.value === right.value) === equal;
}

/**
 * Fold top-level `if` statements whose condition depends only on
 * `process.env.*` reads, as a `--target standalone` program observes them.
 *
 * @param source - one module's source text
 * @param define - the compile's `define` map; a `process.env.NAME` key with a
 *   string-literal value overrides the standalone `undefined`
 */
export function foldStandaloneProcessEnvBranches(
  source: string,
  define?: Defines,
  others: OtherNames = "absent",
): string {
  if (!PROCESS_ENV_RE.test(source)) return source;
  const sf = ts.createSourceFile("__standalone_env_fold__.ts", source, ts.ScriptTarget.Latest, true);

  const blanks: Array<[number, number]> = [];
  const foldIf = (stmt: ts.IfStatement): void => {
    const taken = evaluate(stmt.expression, (read) => envValue(read, define, others));
    if (taken === undefined) return;
    const kept = taken ? stmt.thenStatement : stmt.elseStatement;
    const dropped = taken ? stmt.elseStatement : stmt.thenStatement;
    if (dropped && declaresHoistedBinding(dropped)) return;
    if (taken) {
      blanks.push([stmt.getStart(sf), stmt.thenStatement.getStart(sf)]);
      if (stmt.elseStatement) blanks.push([stmt.thenStatement.end, stmt.elseStatement.end]);
    } else {
      blanks.push([stmt.getStart(sf), stmt.elseStatement ? stmt.elseStatement.getStart(sf) : stmt.end]);
    }
    if (!kept) return;
    // A kept block is flattened only when that cannot change its lexical scope;
    // a kept `else if` becomes a top-level statement and is folded in turn.
    if (ts.isBlock(kept) && blockIsUnwrappable(kept)) {
      blanks.push([kept.getStart(sf), kept.getStart(sf) + 1]);
      blanks.push([kept.end - 1, kept.end]);
    } else if (ts.isIfStatement(kept)) {
      foldIf(kept);
    }
  };

  for (const stmt of sf.statements) {
    if (ts.isIfStatement(stmt)) foldIf(stmt);
  }
  if (blanks.length === 0) return source;

  const chars = source.split("");
  for (const [start, end] of blanks) {
    for (let i = start; i < end; i++) {
      if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " ";
    }
  }
  return chars.join("");
}

/**
 * {@link foldStandaloneProcessEnvBranches}, and every other `process.env.NAME` read of a known value replaced by it: most
 * programs of the Prepared path have no `process`, so such a read would throw. A file that stores into the environment
 * keeps its reads: a folded one would not see the store, and where there is no `process` they throw as the store does.
 */
export function foldStandaloneProcessEnv(source: string, define: Defines | undefined, others: OtherNames): string {
  if (!PROCESS_ENV_RE.test(source)) return source;
  const parse = (text: string) =>
    ts.createSourceFile("__standalone_env_reads__.js", text, ts.ScriptTarget.Latest, true);
  if (storesIntoEnv(parse(source))) return source;
  const folded = foldStandaloneProcessEnvBranches(source, define, others);
  let result = "";
  let position = 0;
  const visit = (node: ts.Node): void => {
    const known = ts.isExpression(node) ? envValue(node, define, others) : null;
    if (!known) {
      ts.forEachChild(node, visit);
      return;
    }
    result += folded.slice(position, node.getStart()) + (JSON.stringify(known.value) ?? "(void 0)");
    position = node.end;
  };
  visit(parse(folded));
  return result + folded.slice(position);
}

/**
 * Whether the file does more with the environment than read names of it, so that a name can have a value in every file:
 * it stores into it, hands it or the `process` on, or has the `process` in another way than by its name.
 */
export function mayChangeEnvironment(source: string): boolean {
  if (!/\bprocess\b/.test(source)) return false;
  const changes = (node: ts.Node): boolean => {
    // `import process from "node:process"`, `require("process")`
    if (ts.isStringLiteralLike(node)) return /^(node:)?process$/.test(node.text);
    if (!ts.isIdentifier(node) || node.text !== "process") return false;
    if (isMemberName(node)) return isMemberOfGlobal(node);
    return !resolvesToSourceBinding(node) && !onlyReads(node);
  };
  const visit = (node: ts.Node): boolean => changes(node) || ts.forEachChild(node, visit) === true;
  return visit(ts.createSourceFile("__environment__.js", source, ts.ScriptTarget.Latest, true));
}

/** `globalThis.process`, `global.process` */
const isMemberOfGlobal = ({ parent }: ts.Identifier): boolean =>
  ts.isPropertyAccessExpression(parent) && /^global(This)?$/.test(parent.expression.getText());

/** Whether the program's `process` is only asked for a name of its environment, or for something else. */
function onlyReads(process: ts.Identifier): boolean {
  const { parent } = process;
  if (ts.isTypeOfExpression(parent)) return true;
  if (!ts.isPropertyAccessExpression(parent)) return false;
  if (parent.name.text !== "env") return true;
  const read = parent.parent;
  return ts.isExpression(read) && processEnvRead(read) !== undefined && !changesEnv(read);
}

const changesEnv = (read: ts.Expression): boolean => isStoreTarget(read) || isDeleteOperand(read);

function storesIntoEnv(node: ts.Node): boolean {
  if (ts.isExpression(node) && processEnvRead(node) && changesEnv(node)) return true;
  return ts.forEachChild(node, storesIntoEnv) === true;
}

/** `process.env.NAME` / `process.env["NAME"]`: the `NAME`, and the `process` it is read from. */
function processEnvRead(expr: ts.Expression): { name: string; process: ts.Identifier } | undefined {
  let object: ts.Expression;
  let name: string;
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.name)) {
    object = expr.expression;
    name = expr.name.text;
  } else if (
    ts.isElementAccessExpression(expr) &&
    (ts.isStringLiteral(expr.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(expr.argumentExpression))
  ) {
    object = expr.expression;
    name = expr.argumentExpression.text;
  } else {
    return undefined;
  }
  object = stripParens(object);
  if (!ts.isPropertyAccessExpression(object) || object.name.text !== "env") return undefined;
  const root = stripParens(object.expression);
  return ts.isIdentifier(root) && root.text === "process" ? { name, process: root } : undefined;
}

/** A `define` value is a JS expression literal; only plain string literals fold. */
function parseStringLiteral(text: string): string | null {
  const trimmed = text.trim();
  if (!/^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')$/.test(trimmed)) return null;
  const sf = ts.createSourceFile("__define__.ts", `(${trimmed})`, ts.ScriptTarget.Latest, false);
  const stmt = sf.statements[0];
  if (!stmt || !ts.isExpressionStatement(stmt)) return null;
  const expr = stripParens(stmt.expression);
  return ts.isStringLiteral(expr) ? expr.text : null;
}

/** A dropped arm may not carry a binding that outlives it (`var`, function). */
function declaresHoistedBinding(stmt: ts.Statement): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isFunctionDeclaration(node)) {
      found = true;
      return;
    }
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === 0) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(stmt);
  return found;
}

/** A kept block may be flattened into the module scope only without lexical bindings. */
function blockIsUnwrappable(block: ts.Block): boolean {
  return block.statements.every(
    (stmt) =>
      !ts.isFunctionDeclaration(stmt) &&
      !ts.isClassDeclaration(stmt) &&
      !(ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0),
  );
}
