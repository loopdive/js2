// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import { isProvidedGlobalName } from "../shared/always-undefined-binding.js";
import { isBindingSiteName } from "../shared/binding-writes.js";
import {
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceMayWriteUnspelledMember,
} from "../shared/intrinsic-prototype-writes.js";
import { isStrictContext } from "../shared/is-strict-function.js";
import { REALM_GLOBAL_NAMES } from "./program/builtin-prototype-keys.js";

/** The eval statement discards its result. The ordinary caller returns undefined after it. */
export function isolatedEvalOwner(site: ts.CallExpression): ts.FunctionExpression | ts.FunctionDeclaration | undefined {
  const stmt = site.parent;
  if (!ts.isExpressionStatement(stmt) || !ts.isBlock(stmt.parent) || stmt.parent.statements.length !== 1) return;
  const fn = stmt.parent.parent;
  if (
    !(ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn)) ||
    fn.asteriskToken ||
    fn.modifiers?.length ||
    isStrictContext(stmt) ||
    ts.isExternalModule(site.getSourceFile())
  )
    return;
  if (
    !fn.parameters.every((p) => ts.isIdentifier(p.name) && safeName(p.name.text) && !p.initializer && !p.dotDotDotToken)
  )
    return;
  return fn;
}

function safeName(name: string): boolean {
  return name !== "eval" && name !== "arguments" && !name.startsWith("__js2wasm_dynamic_function_");
}

function constant(node: ts.Expression): boolean {
  return (
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  );
}

/**
 * A call is transparent to this activation when every value that could reach its callee comes from inside
 * it. Follow binding copies to a fixed point across branches and function bodies. A primitive candidate can
 * still throw an ordinary TypeError. Reads of external vars and incoming parameters may carry user callables.
 */
function internalCallees(
  script: ts.SourceFile,
  locals: ReadonlySet<string>,
  incoming: ReadonlySet<string>,
): Set<string> {
  const unknown = new Set(incoming);
  const copies = new Map<string, Set<string>>();
  const copy = (target: ts.Node, value: ts.Expression | undefined) => {
    if (!ts.isIdentifier(target) || !value || constant(value)) return;
    if (!ts.isIdentifier(value) || !locals.has(value.text)) {
      unknown.add(target.text);
      return;
    }
    const targets = copies.get(value.text) ?? new Set<string>();
    targets.add(target.text);
    copies.set(value.text, targets);
  };
  const walk = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      copy(node.left, node.right);
    if (ts.isVariableDeclaration(node)) copy(node.name, node.initializer);
    ts.forEachChild(node, walk);
  };
  walk(script);
  for (const name of unknown) for (const target of copies.get(name) ?? []) unknown.add(target);
  return new Set([...locals].filter((name) => !unknown.has(name)));
}

/** The bindings an admitted text may read or write, and the callees proven internal to its evaluation. */
interface IsolatedScope {
  readonly names: ReadonlySet<string>;
  readonly incoming: ReadonlySet<string>;
  readonly callees: ReadonlySet<string>;
}

/** Only side-effect-free reads and ordinary binding writes can run unless the callee is proven internal.
 * The check walks escaping function bodies too, since they retain this environment after eval returns. */
function isolatedScript(
  script: ts.SourceFile,
  names: ReadonlySet<string>,
  locals: ReadonlySet<string>,
  incoming: ReadonlySet<string>,
): boolean {
  const scope: IsolatedScope = { names, incoming, callees: internalCallees(script, locals, incoming) };
  return isolatedStatements(script.statements, scope);
}

function isolatedValue(node: ts.Expression, scope: IsolatedScope): boolean {
  if (constant(node) || (ts.isIdentifier(node) && scope.names.has(node.text))) return true;
  if (ts.isParenthesizedExpression(node) || ts.isTypeOfExpression(node) || ts.isVoidExpression(node))
    return isolatedValue(node.expression, scope);
  // Deleting a parameter binding is an observable `false`, never a deletion.
  if (ts.isDeleteExpression(node)) return ts.isIdentifier(node.expression) && scope.incoming.has(node.expression.text);
  return (
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    ts.isIdentifier(node.expression) &&
    scope.callees.has(node.expression.text) &&
    node.arguments.every((arg) => isolatedValue(arg, scope))
  );
}

function isolatedStatements(list: readonly ts.Statement[], scope: IsolatedScope): boolean {
  return list.every((stmt) => isolatedStatement(stmt, scope));
}

function isolatedStatement(stmt: ts.Statement, scope: IsolatedScope): boolean {
  if (ts.isBlock(stmt)) return isolatedStatements(stmt.statements, scope);
  if (ts.isEmptyStatement(stmt)) return true;
  if (ts.isReturnStatement(stmt)) return !stmt.expression || isolatedValue(stmt.expression, scope);
  if (ts.isBreakStatement(stmt)) return !stmt.label && !!ts.findAncestor(stmt, ts.isSwitchStatement);
  if (ts.isSwitchStatement(stmt))
    return (
      isolatedValue(stmt.expression, scope) &&
      stmt.caseBlock.clauses.every(
        (clause) =>
          (!ts.isCaseClause(clause) || isolatedValue(clause.expression, scope)) &&
          isolatedStatements(clause.statements, scope),
      )
    );
  if (ts.isIfStatement(stmt))
    return (
      isolatedValue(stmt.expression, scope) &&
      isolatedStatement(stmt.thenStatement, scope) &&
      (!stmt.elseStatement || isolatedStatement(stmt.elseStatement, scope))
    );
  if (ts.isFunctionDeclaration(stmt) || ts.isVariableStatement(stmt)) return isolatedDeclaration(stmt, scope);
  if (!ts.isExpressionStatement(stmt)) return false;
  const expr = stmt.expression;
  if (!ts.isBinaryExpression(expr)) return isolatedValue(expr, scope);
  return (
    expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(expr.left) &&
    scope.names.has(expr.left.text) &&
    isolatedValue(expr.right, scope)
  );
}

/** A parameterless plain function whose body is admitted, or `var`s of plain names with admitted initializers. */
function isolatedDeclaration(stmt: ts.FunctionDeclaration | ts.VariableStatement, scope: IsolatedScope): boolean {
  if (ts.isFunctionDeclaration(stmt))
    return (
      !!stmt.name &&
      safeName(stmt.name.text) &&
      !stmt.modifiers?.length &&
      !stmt.asteriskToken &&
      !stmt.parameters.length &&
      !!stmt.body &&
      isolatedStatements(stmt.body.statements, scope)
    );
  return (
    !(stmt.declarationList.flags & ts.NodeFlags.BlockScoped) &&
    stmt.declarationList.declarations.every(
      (d) =>
        ts.isIdentifier(d.name) && safeName(d.name.text) && (!d.initializer || isolatedValue(d.initializer, scope)),
    )
  );
}

/** Refuse typed or competing homes: a second declaration with an initializer or a function of the same name can
 * participate in file-local value proofs that cannot see the called source's writes. */
function uninitializedGlobals(entry: ts.SourceFile, closedSites: ReadonlySet<ts.Node>): ReadonlySet<string> {
  const unique = new Map<string, ts.Identifier>();
  const repeated = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isBindingSiteName(node)) {
      if (unique.has(node.text)) repeated.add(node.text);
      else unique.set(node.text, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(entry);
  const names = new Set<string>();
  for (const [name, id] of unique) {
    const d = id.parent;
    if (
      !ts.isVariableDeclaration(d) ||
      d.name !== id ||
      d.initializer ||
      !ts.isVariableDeclarationList(d.parent) ||
      d.parent.flags & ts.NodeFlags.BlockScoped ||
      !ts.isVariableStatement(d.parent.parent) ||
      d.parent.parent.parent !== entry ||
      repeated.has(name)
    )
      continue;
    if (
      safeName(name) &&
      !isProvidedGlobalName(name) &&
      !REALM_GLOBAL_NAMES.has(name) &&
      !Object.hasOwn(Object.prototype, name) &&
      !sourceMayWriteBindingUnseen(entry, name, { memberWritesOnly: true, closedSites })
    )
      names.add(name);
  }
  return names;
}

/** Eval's fresh deletable var bindings can be represented by ordinary function locals only if neither
 * their deletion nor inspection of either activation is reachable. Outer reads/writes require an ordinary script-var home. */
export function hasIsolatedEvalBindings(
  site: ts.CallExpression,
  sourceFile: ts.SourceFile,
  declaredNames: Iterable<string>,
  inputNames: readonly string[],
  closedSites: ReadonlySet<ts.Node>,
): boolean {
  const entry = site.getSourceFile();
  if (
    sourceMayWriteGlobalObject(entry) ||
    sourceMayWriteUnspelledMember(entry) ||
    sourceMayWriteBindingUnseen(entry, "eval", { closedSites })
  )
    return false;
  const locals = new Set(declaredNames);
  const incoming = new Set(inputNames);
  const names = new Set([...locals, ...incoming]);
  if (![...names].every(safeName)) return false;
  for (const name of uninitializedGlobals(entry, closedSites)) names.add(name);
  return isolatedScript(sourceFile, names, locals, incoming);
}
