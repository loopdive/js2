// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8573) TypeScript's binder reads `const { x } = require("id")` in a JavaScript file as an import, by the spelling
// alone: `x` gets an alias symbol even where `require` is a function of the program. An alias has no value declaration,
// so nothing finds the variable. Where no CommonJS loader exists, `require` is a name like any other.
import { isJavaScriptSyntax } from "../shared/js-source-file.js";
import { ts } from "../ts-api.js";

/** The initializers the binder reads as an import: `require("id")`, or a member of it. */
function isRequireResult(expression: ts.Expression): boolean {
  let root = expression;
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression;
  return (
    ts.isCallExpression(root) &&
    ts.isIdentifier(root.expression) &&
    root.expression.text === "require" &&
    root.arguments.length === 1 &&
    ts.isStringLiteralLike(root.arguments[0]!)
  );
}

/** The binder makes an alias only of a declaration that carries the JavaScript mark. */
function clearJavaScriptMark(declaration: ts.VariableDeclaration | ts.ArrayBindingElement): void {
  (declaration as { flags: ts.NodeFlags }).flags &= ~ts.NodeFlags.JavaScriptFile;
}

/** A top-level `const`, `let` or `var` statement declares it: its storage follows from its type, not from its value. */
function isModuleBinding(declaration: ts.VariableDeclaration): boolean {
  const statement = declaration.parent.parent;
  return ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent);
}

/** Types the declaration `any`, as its alias was. */
function typeAsAny(declaration: ts.VariableDeclaration): void {
  const { end } = declaration.name;
  const annotation = ts.setTextRange(ts.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword), { pos: end, end });
  (annotation as { parent: ts.Node }).parent = declaration;
  (declaration as { type?: ts.TypeNode }).type = annotation;
}

/**
 * Makes the binder give the names bound to a `require("…")` result the symbols of variables. Call it before the source
 * is bound, and after its syntax is checked: a JavaScript file may not hold the annotation this writes.
 *
 * A module binding keeps the type `any`. An inferred one promises a number or a string where the program computes a
 * member dynamically, and gives the binding a storage that cannot hold it (#8508).
 */
export function bindRequireResultsAsVariables(source: ts.SourceFile): void {
  if (!isJavaScriptSyntax(source) || !/\brequire\b/.test(source.text)) return;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer && isRequireResult(node.initializer)) {
      clearJavaScriptMark(node);
      if (!ts.isIdentifier(node.name)) node.name.elements.forEach(clearJavaScriptMark);
      if (isModuleBinding(node)) typeAsAny(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
