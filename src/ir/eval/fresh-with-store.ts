// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { bindsOrEvaluates } from "../../frontend/eval/script.js";
import { excludedGlobalKey } from "../realm/script-var-properties.js";
import { REALM_GLOBAL_NAMES, OBJECT_PROTOTYPE_KEYS } from "../program/builtin-prototype-keys.js";

// Fresh ordinary data only. No computed keys, spreads, prototype setters or calls.
function inert(value: ts.Expression, functions: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(value)) return value.text === "globalThis" || functions.has(value.text);
  if (ts.isArrayLiteralExpression(value)) return value.elements.every((e) => inert(e, functions));
  if (ts.isObjectLiteralExpression(value))
    return value.properties.every(
      (p) =>
        ts.isPropertyAssignment(p) &&
        ts.isIdentifier(p.name) &&
        p.name.text !== "__proto__" &&
        inert(p.initializer, functions),
    );
  return (
    ts.isFunctionExpression(value) ||
    ts.isNumericLiteral(value) ||
    ts.isStringLiteral(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  );
}

// A fresh Script realm up to one top-level eval. Function bodies have not run.
// Only add data to ordinary declared functions and their original prototypes.
// Never replace a function binding, its prototype, or a realm global.
function freshReceiver(call: ts.CallExpression, receiver: string): ts.ObjectLiteralExpression | undefined {
  if (excludedGlobalKey(receiver)) return;
  const script = call.getSourceFile();
  if (!ts.isExpressionStatement(call.parent) || call.parent.parent !== script || ts.isExternalModule(script)) return;
  const functions = new Set<string>();
  for (const s of script.statements) {
    if (ts.isFunctionDeclaration(s)) {
      if (!s.name || excludedGlobalKey(s.name.text) || s.asteriskToken || s.modifiers?.length) return;
      functions.add(s.name.text);
    }
    if (ts.isClassDeclaration(s) || (ts.isVariableStatement(s) && s.declarationList.flags & ts.NodeFlags.BlockScoped))
      return;
  }
  let object: ts.ObjectLiteralExpression | undefined;
  for (const s of script.statements) {
    if (s === call.parent) return object;
    if (ts.isFunctionDeclaration(s) || ts.isEmptyStatement(s)) continue;
    if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        if (
          !ts.isIdentifier(d.name) ||
          REALM_GLOBAL_NAMES.has(d.name.text) ||
          OBJECT_PROTOTYPE_KEYS.has(d.name.text) ||
          d.name.text === "eval" ||
          functions.has(d.name.text)
        )
          return;
        if (!d.initializer) continue;
        if (!inert(d.initializer, functions)) return;
        if (d.name.text === receiver) object = ts.isObjectLiteralExpression(d.initializer) ? d.initializer : undefined;
      }
      continue;
    }
    if (!ts.isExpressionStatement(s)) return;
    const e = s.expression;
    if (ts.isStringLiteral(e)) continue;
    if (
      !ts.isBinaryExpression(e) ||
      e.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(e.left) ||
      !inert(e.right, functions)
    )
      return;
    const key = e.left.name.text;
    const base = e.left.expression;
    if (base.kind === ts.SyntaxKind.ThisKeyword) {
      if (excludedGlobalKey(key) || functions.has(key) || key === receiver) return;
    } else {
      const fn = ts.isPropertyAccessExpression(base) && base.name.text === "prototype" ? base.expression : base;
      if (
        !ts.isIdentifier(fn) ||
        !functions.has(fn.text) ||
        ["__proto__", "prototype", "caller", "arguments", "length", "name"].includes(key)
      )
        return;
    }
  }
}

/** #8214. The left reference is resolved before the RHS, on a fresh object
 * with an own data property and no unscopables. No caller binding can be stored.
 * A delete also needs its own property, so it cannot reach the outer scope. */
export function freshWithStore(call: ts.CallExpression, text: ts.SourceFile): boolean {
  const [scope] = text.statements;
  if (
    text.statements.length !== 1 ||
    !scope ||
    !ts.isWithStatement(scope) ||
    !ts.isIdentifier(scope.expression) ||
    scope.expression.text === "eval"
  )
    return false;
  const body = scope.statement;
  const statement = ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : body;
  if (!statement || !ts.isExpressionStatement(statement)) return false;
  const e = statement.expression;
  if (
    !ts.isBinaryExpression(e) ||
    e.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isIdentifier(e.left) ||
    bindsOrEvaluates(e.right)
  )
    return false;
  // A closure formed under with could retain its object environment.
  // Leave any reference that might need that environment to the general gate.
  const hasName = (node: ts.Node): boolean => ts.isIdentifier(node) || ts.forEachChild(node, hasName) === true;
  const captures = (node: ts.Node): boolean =>
    ts.isFunctionExpression(node) ? hasName(node) : ts.forEachChild(node, captures) === true;
  if (captures(e.right)) return false;
  const object = freshReceiver(call, scope.expression.text);
  const own = (key: string) =>
    !excludedGlobalKey(key) &&
    !!object?.properties.some((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === key);
  return (
    own(e.left.text) &&
    (ts.isDeleteExpression(e.right)
      ? ts.isIdentifier(e.right.expression) && own(e.right.expression.text)
      : inert(e.right, new Set()))
  );
}

export function freshWithStoreSources(
  calls: ReadonlyMap<ts.CallExpression, ts.SourceFile>,
): ReadonlySet<ts.SourceFile> {
  const sources = new Set<ts.SourceFile>();
  for (const [call, text] of calls) if (freshWithStore(call, text)) sources.add(text);
  return sources;
}
