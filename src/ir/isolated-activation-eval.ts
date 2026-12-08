// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import { isProvidedGlobalName } from "../shared/always-undefined-binding.js";
import { isBindingSiteName } from "../shared/binding-writes.js";
import {
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceMayWriteUnspelledMember,
} from "../shared/intrinsic-prototype-writes.js";
import { outermostTransparent } from "../shared/transparent-expressions.js";
import { REALM_GLOBAL_NAMES } from "./program/builtin-prototype-keys.js";

/** Only this caller's direct eval can observe its activation. Its result and the caller's result are discarded. */
export function isolatedEvalOwner(site: ts.CallExpression): ts.FunctionExpression | undefined {
  const stmt = site.parent;
  if (!ts.isExpressionStatement(stmt) || !ts.isBlock(stmt.parent) || stmt.parent.statements.length !== 1) return;
  const fn = stmt.parent.parent;
  if (!ts.isFunctionExpression(fn) || fn.name || fn.parameters.length || fn.modifiers?.length || fn.asteriskToken)
    return;
  const expr = outermostTransparent(fn);
  const call = expr.parent;
  if (!ts.isCallExpression(call) || call.expression !== expr || call.arguments.length || call.questionDotToken) return;
  const parent = outermostTransparent(call).parent;
  if (!ts.isExpressionStatement(parent) || !ts.isSourceFile(parent.parent) || ts.isExternalModule(parent.parent))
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

/** Declarations, copying binding values and literal branches invoke no user code during this activation.
 * Function values may escape, but their bodies close over no environment and cannot observe their caller. */
function isolatedStatements(script: ts.SourceFile, names: ReadonlySet<string>): boolean {
  const value = (node: ts.Expression) => constant(node) || (ts.isIdentifier(node) && names.has(node.text));
  const statement = (stmt: ts.Statement): boolean => {
    if (ts.isBlock(stmt)) return stmt.statements.every(statement);
    if (ts.isEmptyStatement(stmt)) return true;
    if (ts.isIfStatement(stmt))
      return (
        (stmt.expression.kind === ts.SyntaxKind.TrueKeyword || stmt.expression.kind === ts.SyntaxKind.FalseKeyword) &&
        statement(stmt.thenStatement) &&
        (!stmt.elseStatement || statement(stmt.elseStatement))
      );
    if (ts.isFunctionDeclaration(stmt)) {
      if (
        !stmt.name ||
        !safeName(stmt.name.text) ||
        stmt.modifiers?.length ||
        stmt.asteriskToken ||
        stmt.parameters.length ||
        !stmt.body
      )
        return false;
      const body = stmt.body.statements;
      return (
        !body.length ||
        (body.length === 1 && ts.isReturnStatement(body[0]!) && (!body[0].expression || constant(body[0].expression)))
      );
    }
    if (ts.isVariableStatement(stmt))
      return (
        !(stmt.declarationList.flags & ts.NodeFlags.BlockScoped) &&
        stmt.declarationList.declarations.every(
          (d) => ts.isIdentifier(d.name) && safeName(d.name.text) && (!d.initializer || value(d.initializer)),
        )
      );
    if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) return false;
    const { left, operatorToken, right } = stmt.expression;
    return (
      operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(left) && names.has(left.text) && value(right)
    );
  };
  return script.statements.every(statement);
}

/** Refuse typed or competing homes: a second declaration with an initializer or a function of the same name can
 * participate in file-local value proofs that cannot see the called source's writes. */
function uninitializedGlobals(entry: ts.SourceFile, closedSites: Set<ts.Node>): ReadonlySet<string> {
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
 * deletion nor inspection of either activation is reachable. Outer reads/writes require an ordinary script-var home. */
export function hasIsolatedEvalBindings(
  site: ts.CallExpression,
  sourceFile: ts.SourceFile,
  declaredNames: Iterable<string>,
): boolean {
  const entry = site.getSourceFile();
  const closedSites = new Set([site.expression]);
  if (
    sourceMayWriteGlobalObject(entry) ||
    sourceMayWriteUnspelledMember(entry) ||
    sourceMayWriteBindingUnseen(entry, "eval", { closedSites })
  )
    return false;
  const names = new Set(declaredNames);
  if (![...names].every(safeName)) return false;
  for (const name of uninitializedGlobals(entry, closedSites)) names.add(name);
  return isolatedStatements(sourceFile, names);
}
