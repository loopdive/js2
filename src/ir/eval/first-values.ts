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
