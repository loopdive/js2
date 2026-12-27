// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10031) The method a call through a value probably reaches: `has.call(object, key)` and `isArray(list)` after
 * `var has = Object.prototype.hasOwnProperty, isArray = Array.isArray`. Only the name is looked for, not the binding's
 * scope or its other values: the call asks the callee itself which function it is.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

/** The method each name of a file is given, or `undefined` where the file gives it several. */
type MethodsByName = ReadonlyMap<string, string | undefined>;

const files = new WeakMap<ts.SourceFile, MethodsByName>();

/** The name of the method that `callee` of a call may be, where `callee` is a binding or the `call` of a function. */
export function borrowedMethod(callee: ts.Expression): string | undefined {
  if (callee.pos < 0) return undefined;
  if (!ts.isPropertyAccessExpression(callee)) return methodOf(callee);
  if (callee.name.text !== "call") return undefined;
  const borrowed = skipOuterExpressions(callee.expression);
  return ts.isPropertyAccessExpression(borrowed) ? borrowed.name.text : methodOf(borrowed);
}

function methodOf(value: ts.Expression): string | undefined {
  if (!ts.isIdentifier(value)) return undefined;
  const file = value.getSourceFile();
  let methods = files.get(file);
  if (methods === undefined) files.set(file, (methods = methodsByName(file)));
  return methods.get(value.text);
}

function methodsByName(file: ts.SourceFile): MethodsByName {
  const methods = new Map<string, string | undefined>();
  const give = (name: ts.Node, method: ts.Node | undefined): void => {
    if (!ts.isIdentifier(name) || method === undefined || !ts.isIdentifier(method)) return;
    const known = methods.has(name.text) && methods.get(name.text) !== method.text;
    methods.set(name.text, known ? undefined : method.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) give(node.name, readName(node.initializer));
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      give(node.left, readName(node.right));
    else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent))
      give(node.name, node.propertyName ?? node.name);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return methods;
}

/** The name of the member that `value` reads. */
function readName(value: ts.Expression | undefined): ts.Node | undefined {
  const read = value && skipOuterExpressions(value);
  return read && ts.isPropertyAccessExpression(read) ? read.name : undefined;
}
