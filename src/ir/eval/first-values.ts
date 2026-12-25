// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a variable is likely to hold where a call reads it, from the source alone. A guess: the code that uses one
 * compares the value or the text with it when it runs, so no scope or later store is looked at.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

type FirstValue = ts.Expression | ts.FunctionDeclaration;

/** What `value` is, or the first value of the variable it names, whatever its scope. */
export function firstValue(value: ts.Expression): FirstValue | undefined {
  const node = skipOuterExpressions(value);
  if (!ts.isIdentifier(node)) return node;
  const first = firstValuesOf(node.getSourceFile()).get(node.text);
  return first && ts.isExpression(first) ? skipOuterExpressions(first) : first;
}

/** The elements of the list whose values the variable `name` takes in turn: that of a `for`-`of`, or of a `forEach`. */
export function listedValues(name: ts.Identifier): readonly ts.Expression[] {
  const binder = ts.findAncestor(name, (node) => boundInTurn(node) === name.text);
  if (!binder) return [];
  const list = ts.isForOfStatement(binder) ? binder.expression : forEachReceiver(binder);
  const held = list && firstValue(list);
  return held && ts.isArrayLiteralExpression(held) ? held.elements : [];
}

/** The name of the variable that `node` gives one value after another, where it may be such a loop. */
function boundInTurn(node: ts.Node): string | undefined {
  let binding: ts.BindingName | undefined;
  if (ts.isForOfStatement(node))
    binding = ts.isVariableDeclarationList(node.initializer) ? node.initializer.declarations[0]?.name : undefined;
  else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) binding = node.parameters[0]?.name;
  return binding && ts.isIdentifier(binding) ? binding.text : undefined;
}

/** `list` of `list.forEach(callback)`. */
function forEachReceiver({ parent }: ts.Node): ts.Expression | undefined {
  if (!ts.isCallExpression(parent) || !ts.isPropertyAccessExpression(parent.expression)) return undefined;
  return parent.expression.name.text === "forEach" ? parent.expression.expression : undefined;
}

const firstValues = new WeakMap<ts.SourceFile, ReadonlyMap<string, FirstValue>>();

/** The initializer of the first variable, or the first function declaration, of each name in `file`. */
function firstValuesOf(file: ts.SourceFile): ReadonlyMap<string, FirstValue> {
  const known = firstValues.get(file);
  if (known) return known;
  const values = new Map<string, FirstValue>();
  collectFirstValues(file, values);
  firstValues.set(file, values);
  return values;
}

function collectFirstValues(node: ts.Node, values: Map<string, FirstValue>): void {
  const value = ts.isFunctionDeclaration(node) ? node : ts.isVariableDeclaration(node) ? node.initializer : undefined;
  const name = value && (node as ts.FunctionDeclaration | ts.VariableDeclaration).name;
  if (name && ts.isIdentifier(name) && !values.has(name.text)) values.set(name.text, value);
  ts.forEachChild(node, (child) => collectFirstValues(child, values));
}
