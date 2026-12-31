// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8573) TypeScript's binder reads `const { x } = require("id")` in a JavaScript file as an import, by the spelling
// alone: `x` gets an alias symbol even where `require` is a function of the program. An alias has no value declaration,
// so nothing finds the variable. (#10695) It reads `module.exports` and `exports` as the file's own exports in the same
// way, also where the program declares these names or nothing does. Where no CommonJS loader exists, `require`, `module`
// and `exports` are names like any other.
import { isJavaScriptSyntax } from "../shared/js-source-file.js";
import { ts } from "../ts-api.js";

/** What the binder reads as an import where a variable starts with it: `require("id")`, or a member of it. */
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

/** Whether `expression` is spelled `exports`, `module.exports`, or as a member of one of them. */
function isSpelledAsExports(expression: ts.Node): boolean {
  if (ts.isIdentifier(expression)) return expression.text === "exports";
  if (!ts.isPropertyAccessExpression(expression) && !ts.isElementAccessExpression(expression)) return false;
  const object = expression.expression;
  const key = ts.isPropertyAccessExpression(expression) ? expression.name : expression.argumentExpression;
  const isModuleExports = ts.isIdentifier(object) && object.text === "module";
  return isModuleExports
    ? (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === "exports"
    : isSpelledAsExports(object);
}

/**
 * Whether the binder can take `node` for CommonJS, and the file for a module by it: `require("id")`, a member of the
 * exports, its write, or `defineProperty` on it.
 */
function mayBindAsCommonJs(node: ts.Node): boolean {
  if (ts.isBinaryExpression(node)) return isSpelledAsExports(node.left);
  if (ts.isCallExpression(node))
    return isRequireResult(node) || (node.arguments.length === 3 && isSpelledAsExports(node.arguments[0]!));
  return !ts.isIdentifier(node) && isSpelledAsExports(node);
}

/** The binder gives CommonJS's meaning only to a node that carries the JavaScript mark. */
function clearJavaScriptMark(node: ts.Node): void {
  (node as { flags: ts.NodeFlags }).flags &= ~ts.NodeFlags.JavaScriptFile;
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
 * Makes the binder read `require`, `module` and `exports` as ordinary names: what is bound to a `require("…")` result
 * gets the symbol of a variable, and a write of `module.exports` declares nothing. Call it before the source is bound,
 * and after its syntax is checked: a JavaScript file may not hold the annotation this writes.
 *
 * A module binding keeps the type `any`. An inferred one promises a number or a string where the program computes a
 * member dynamically, and gives the binding a storage that cannot hold it (#8508).
 */
export function bindCommonJsAsOrdinaryNames(source: ts.SourceFile): void {
  if (!isJavaScriptSyntax(source) || !/\b(?:require|exports)\b/.test(source.text)) return;
  const visit = (node: ts.Node): void => {
    if (mayBindAsCommonJs(node)) clearJavaScriptMark(node);
    if (ts.isVariableDeclaration(node) && node.initializer && isRequireResult(node.initializer)) {
      clearJavaScriptMark(node);
      if (!ts.isIdentifier(node.name)) node.name.elements.forEach(clearJavaScriptMark);
      if (isModuleBinding(node)) typeAsAny(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
