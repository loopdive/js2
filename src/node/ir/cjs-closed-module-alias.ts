// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { resolvesToSourceBinding } from "../../ir/analysis/ast-scope.js";
import {
  isAssignmentOperator,
  isDeclaredLocalName,
  isNonReferenceName,
  stripParens,
} from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

function isAnd(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
}

/** A truthy wrapper object or loader cannot be the result of the left operand of &&. */
function onlyTests(value: ts.Expression): boolean {
  while (isAnd(value.parent) && value.parent.right === value) value = value.parent;
  const parent = value.parent;
  return (
    (isAnd(parent) && parent.left === value) ||
    (ts.isIfStatement(parent) && parent.expression === value) ||
    (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) ||
    ts.isTypeOfExpression(parent)
  );
}

/** The local in `const local = guards && module`. No other truthy value can reach the binding. */
function aliasAt(id: ts.Identifier): ts.Identifier | undefined {
  const parent = id.parent;
  const init = isAnd(parent) && parent.right === id ? parent : id;
  const decl = init.parent;
  return ts.isVariableDeclaration(decl) && decl.initializer === init && ts.isIdentifier(decl.name)
    ? decl.name
    : undefined;
}

/** Find a candidate without recording all the references in a large source file. */
function firstAlias(node: ts.Node): ts.Identifier | undefined {
  if (ts.isIdentifier(node) && node.text === "module" && aliasAt(node)) return node;
  return ts.forEachChild(node, firstAlias);
}

/** Only primitive initializers, fresh tables and calls with no user callbacks
 * may precede a probe of an inherited property. An arbitrary call, even
 * with no module argument, could put a getter on Object.prototype. */
function inertPrefix(node: ts.Expression, initialized: ReadonlySet<string>): boolean {
  const inert = (expr: ts.Expression) => inertPrefix(expr, initialized);
  if (ts.isIdentifier(node)) return initialized.has(node.text) || !resolvesToSourceBinding(node);
  if (
    ts.isLiteralExpression(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  )
    return true;
  if (ts.isTypeOfExpression(node) || ts.isParenthesizedExpression(node) || ts.isPropertyAccessExpression(node))
    return inert(node.expression);
  if (ts.isPrefixUnaryExpression(node))
    return (
      node.operator !== ts.SyntaxKind.PlusPlusToken &&
      node.operator !== ts.SyntaxKind.MinusMinusToken &&
      inert(node.operand)
    );
  if (ts.isBinaryExpression(node))
    return !isAssignmentOperator(node.operatorToken.kind) && inert(node.left) && inert(node.right);
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(inert);
  if (ts.isObjectLiteralExpression(node))
    return node.properties.every(
      (prop) => ts.isPropertyAssignment(prop) && !ts.isComputedPropertyName(prop.name) && inert(prop.initializer),
    );
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (ts.isIdentifier(callee) && callee.text === "RegExp" && !resolvesToSourceBinding(callee))
      return node.arguments.every(inert);
    if (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "join" &&
      ts.isArrayLiteralExpression(callee.expression)
    )
      return inert(callee.expression) && node.arguments.every(inert);
    // A parameterless global-object probe executes only a return statement.
    return (
      ts.isCallExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "Function" &&
      !resolvesToSourceBinding(callee.expression) &&
      node.arguments.length === 0 &&
      callee.arguments.length === 1 &&
      ts.isStringLiteral(callee.arguments[0]) &&
      /^\s*return[ \t]+this\s*;?\s*$/.test(callee.arguments[0].text)
    );
  }
  return false;
}

/** The probe must occur once, during the initial run of an immediate wrapper. */
function initialGuard(alias: ts.Identifier, probe: ts.PropertyAccessExpression): boolean {
  const declaration = alias.parent;
  if (
    !ts.isVariableDeclaration(declaration) ||
    !declaration.initializer ||
    probe.pos < declaration.initializer.pos ||
    probe.end > declaration.initializer.end
  )
    return false;
  const statement = declaration.parent.parent;
  if (!ts.isVariableStatement(statement) || !ts.isBlock(statement.parent)) return false;
  const block = statement.parent;
  const fn = block.parent;
  if (!ts.isFunctionExpression(fn) || fn.parameters.length || fn.asteriskToken || fn.modifiers || fn.name) return false;
  const call =
    ts.isPropertyAccessExpression(fn.parent) && fn.parent.name.text === "call" ? fn.parent.parent : fn.parent;
  if (
    !ts.isCallExpression(call) ||
    (call.expression === fn
      ? call.arguments.length !== 0
      : call.arguments.length !== 1 || call.arguments[0].kind !== ts.SyntaxKind.ThisKeyword)
  )
    return false;
  const first = alias.getSourceFile().statements.find((s) => !ts.isEmptyStatement(s));
  if (!first || !ts.isExpressionStatement(first) || stripParens(first.expression) !== call) return false;
  const initialized = new Set<string>();
  const tables = new Set<string>();
  const keys = new Set<string>();
  for (const s of block.statements) {
    if (ts.isVariableStatement(s)) {
      for (const decl of s.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) return false;
        const name = decl.name.text;
        const value = decl.initializer;
        if (!value) continue;
        if (initialized.has(name) || !inertPrefix(value, initialized)) return false;
        initialized.add(name);
        if (ts.isObjectLiteralExpression(value) && !value.properties.length) tables.add(name);
        if (ts.isStringLiteralLike(value) && value.text !== "__proto__") keys.add(name);
      }
    } else {
      // Chained stores into fresh local tables cannot install a prototype getter.
      if (!ts.isExpressionStatement(s)) return false;
      let expr = s.expression;
      while (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const lhs = expr.left;
        if (
          !ts.isElementAccessExpression(lhs) ||
          !ts.isIdentifier(lhs.expression) ||
          !tables.has(lhs.expression.text) ||
          !ts.isIdentifier(lhs.argumentExpression) ||
          !keys.has(lhs.argumentExpression.text)
        )
          return false;
        expr = expr.right;
      }
      if (!inertPrefix(expr, initialized)) return false;
    }
    if (s === statement) return true;
  }
  return false;
}

export type ModuleAliasAccess = "open" | "closed" | "fresh";

/**
 * (#10095) Refine the case where a module object and a read of .require occur
 * in the same file. Check every use, including those in nested functions.
 * Keep method lookup and the original receiver at the call site. A second
 * binding of either spelling, even in another scope, defeats this proof.
 */
export function moduleAliasAccess(source: ts.SourceFile, specifiers: ReadonlySet<string>): ModuleAliasAccess {
  const init = firstAlias(source);
  const alias = init && aliasAt(init);
  if (!alias || alias.text === "module" || alias.text === "require" || alias.text === "exports") return "open";
  let needsFreshModule = false;
  let calls = 0;
  function safe(id: ts.Identifier): boolean {
    if (id === alias || id === init) return true;
    if (isDeclaredLocalName(id)) return false;
    if (onlyTests(id)) return true;
    const access = id.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== id) return false;
    const use = access.parent;
    if (access.name.text === "exports") {
      return (
        ts.isBinaryExpression(use) &&
        ((use.left === access && use.operatorToken.kind === ts.SyntaxKind.EqualsToken) ||
          use.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
      );
    }
    if (access.name.text !== "require") {
      if (
        id.text !== "module" ||
        !ts.isPrefixUnaryExpression(use) ||
        use.operator !== ts.SyntaxKind.ExclamationToken ||
        !initialGuard(alias!, access)
      )
        return false;
      needsFreshModule = true;
      return true;
    }
    if (onlyTests(access)) return true;
    if (!ts.isCallExpression(use) || use.expression !== access || use.arguments.length !== 1) return false;
    const arg = use.arguments[0];
    if (!ts.isStringLiteralLike(arg) || !specifiers.has(arg.text)) return false;
    calls++;
    return true;
  }
  const unsafe = (node: ts.Node): boolean => {
    if (ts.isWithStatement(node)) return true;
    if (
      ts.isIdentifier(node) &&
      (node.text === alias.text || node.text === "module" || node.text === "eval") &&
      (isDeclaredLocalName(node) || !isNonReferenceName(node)) &&
      (node.text === "eval" || !safe(node))
    )
      return true;
    return ts.forEachChild(node, (child) => unsafe(child) || undefined) === true;
  };
  if (unsafe(source) || !calls) return "open";
  return needsFreshModule ? "fresh" : "closed";
}
