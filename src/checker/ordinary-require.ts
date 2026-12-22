// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8573) TypeScript's binder reads `const { x } = require("id")` in a JavaScript file as an import, by the spelling
// alone: `x` gets an alias symbol even where `require` is a function of the program. An alias has no value declaration,
// so nothing finds the variable. Where no CommonJS loader exists, `require` is a name like any other.
import { ts } from "../ts-api.js";

/** `require(…)`, or a member of its result: the initializers the binder looks at. */
function isRequireResult(expression: ts.Expression): boolean {
  let root = expression;
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression;
  return ts.isCallExpression(root) && ts.isIdentifier(root.expression) && root.expression.text === "require";
}

/** The binder makes an alias only of a declaration that carries the JavaScript mark. */
function clearJavaScriptMark(declaration: ts.VariableDeclaration | ts.ArrayBindingElement): void {
  (declaration as { flags: ts.NodeFlags }).flags &= ~ts.NodeFlags.JavaScriptFile;
}

/** Makes the binder give the names bound to a `require(…)` result the symbols of variables. Call it before binding. */
export function bindRequireResultsAsVariables(source: ts.SourceFile): ts.SourceFile {
  if (!/\brequire\b/.test(source.text)) return source;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer && isRequireResult(node.initializer)) {
      clearJavaScriptMark(node);
      if (!ts.isIdentifier(node.name)) node.name.elements.forEach(clearJavaScriptMark);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return source;
}
