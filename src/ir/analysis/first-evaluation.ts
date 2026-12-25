// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7980) Evaluation order at a script's start: whether a reference is evaluated before any code of the script runs.
 * Before the first statement that runs anything only GlobalDeclarationInstantiation (§16.1.7) has run, and it calls
 * no user code, so the realm's own global properties are still the built-ins there, whatever later code may write.
 */
import { ts } from "../../ts-api.js";
import { isProvidedGlobalName } from "../../shared/contracts/provided-global-name.js";
import { isInertStatement } from "../../shared/inert-statement.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { isStringStatement } from "../../shared/use-strict-directive.js";
import { namesBeforeScript } from "./ast-scope.js";

/**
 * Whether `reference` precedes any possible user code or global replacement. On
 * the way up to its statement it is each time the part its parent evaluates first.
 */
export function readsBeforeAnyCode(reference: ts.Expression): boolean {
  // The extended prefix proof covers Function construction. Eval has additional
  // publication and caller-scope obligations; keep its admission unchanged.
  const functionSite = ts.isIdentifier(reference) && reference.text === "Function";
  let node: ts.Node = reference;
  for (;;) {
    const parent = node.parent;
    if (ts.isSourceFile(parent)) {
      const index = parent.statements.indexOf(node as ts.Statement);
      if (index < 0) return false;
      const prefix = parent.statements.slice(0, index);
      if (prefix.every(runsNothing)) return true;
      return functionSite && inertSetup(parent, prefix);
    }
    if (
      functionSite &&
      ts.isBlock(parent) &&
      parent.statements[0] === node &&
      ts.isTryStatement(parent.parent) &&
      parent.parent.tryBlock === parent
    ) {
      node = parent.parent;
      continue;
    }
    if (!evaluatesFirst(parent, node)) return false;
    node = parent;
  }
}

/** A call's or `new`'s callee, a member access's object, the first declarator's initializer, or the whole child. */
function evaluatesFirst(parent: ts.Node, child: ts.Node): boolean {
  if (
    ts.isCallExpression(parent) ||
    ts.isNewExpression(parent) ||
    ts.isPropertyAccessExpression(parent) ||
    ts.isElementAccessExpression(parent)
  )
    return parent.expression === child;
  if (ts.isVariableDeclarationList(parent)) return parent.declarations[0] === child;
  if (ts.isVariableDeclaration(parent)) return parent.initializer === child;
  return ts.isParenthesizedExpression(parent) || ts.isExpressionStatement(parent) || ts.isVariableStatement(parent);
}

/**
 * A top-level statement that runs no code: a function declaration, an empty or `debugger` statement, `var`s without
 * initializers, or a string literal statement (a directive such as `"use strict";` among them), whose evaluation reads
 * nothing.
 */
function runsNothing(statement: ts.Statement): boolean {
  if (ts.isFunctionDeclaration(statement) || isInertStatement(statement) || isStringStatement(statement)) return true;
  return (
    ts.isVariableStatement(statement) &&
    (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0 &&
    statement.declarationList.declarations.every((declaration) => declaration.initializer === undefined)
  );
}

/** In a fresh Script, an ordinary hoisted function and its original prototype
 * have no user setters. No calls, computed writes or replacement of these
 * bindings or prototype links may precede the reference. */
export function inertSetup(script: ts.SourceFile, prefix: readonly ts.Statement[]): boolean {
  const functions = new Set<string>();
  for (const statement of script.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      if (statement.asteriskToken || statement.modifiers?.length || !statement.body) return false;
      functions.add(statement.name.text);
    }
  }
  const literal = (node: ts.Expression): boolean => {
    if (
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isStringLiteral(node) ||
      ts.isNumericLiteral(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword
    )
      return true;
    if (ts.isIdentifier(node)) return functions.has(node.text) || node.text === "globalThis";
    return (
      ts.isObjectLiteralExpression(node) &&
      node.properties.every(
        (p) => ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && literal(p.initializer),
      )
    );
  };
  return prefix.every((statement) => {
    if (runsNothing(statement)) return true;
    if (ts.isVariableStatement(statement)) {
      return (
        (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0 &&
        statement.declarationList.declarations.every(
          (d) =>
            ts.isIdentifier(d.name) &&
            !functions.has(d.name.text) &&
            d.name.text !== "Function" &&
            d.name.text !== "eval" &&
            (!d.initializer || literal(d.initializer)),
        )
      );
    }
    if (!ts.isExpressionStatement(statement)) return false;
    const expr = statement.expression;
    if (
      !ts.isBinaryExpression(expr) ||
      expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(expr.left) ||
      !literal(expr.right)
    )
      return false;
    if (["__proto__", "prototype", "caller", "arguments"].includes(expr.left.name.text)) return false;
    const target = expr.left.expression;
    const owner =
      ts.isPropertyAccessExpression(target) && target.name.text === "prototype" ? target.expression : target;
    return ts.isIdentifier(owner) && functions.has(owner.text);
  });
}

/**
 * A string written just before CreateDynamicFunction. Only cross simple
 * declarations with no user code and the entry of a try block. A fresh
 * script var creates its own non-configurable data property before any
 * script code runs. The caller excludes other startup scripts and globals.
 */
export function precedingStringBinding(
  reference: ts.Identifier,
  site: ts.CallExpression | ts.NewExpression,
): string | undefined {
  if (isProvidedGlobalName(reference.text) || namesBeforeScript(reference).has(reference.text)) return;
  let node: ts.Node = site;
  while (!ts.isSourceFile(node.parent)) {
    const parent = node.parent;
    if (
      ts.isBlock(parent) &&
      parent.statements[0] === node &&
      ts.isTryStatement(parent.parent) &&
      parent.parent.tryBlock === parent
    ) {
      node = parent.parent;
      continue;
    }
    if (!evaluatesFirst(parent, node)) return;
    node = parent;
  }
  if (ts.isExternalModule(node.parent)) return;
  const statements = node.parent.statements;
  for (let i = statements.indexOf(node as ts.Statement) - 1; i >= 0; i--) {
    const statement = statements[i]!;
    if (
      !ts.isVariableStatement(statement) ||
      statement.modifiers?.length ||
      statement.declarationList.flags & ts.NodeFlags.Using
    )
      return;
    const declarations = statement.declarationList.declarations;
    for (let j = declarations.length - 1; j >= 0; j--) {
      const { name, initializer } = declarations[j]!;
      if (!ts.isIdentifier(name) || !initializer || isProvidedGlobalName(name.text)) return;
      const text = constantStringValue(initializer);
      if (text === undefined || name.text === reference.text) return text;
    }
  }
  return;
}
