// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9899) What a file reads of the global object by its name: `globalThis.process`, `const { process } = globalThis`. */
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";

/**
 * The names in `source` for the object that the globals `first` hold: these, and the variables that start as it
 * (`const root = globalThis`). Scopes are not told apart, so that a name too many may count.
 */
export function namesHolding(source: ts.SourceFile, first: readonly string[]): ReadonlySet<string> {
  const names = new Set(first);
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && isNamed(node.initializer, names))
      names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** The names for the global object in `source`. */
export const globalObjectNames = (source: ts.SourceFile): ReadonlySet<string> =>
  namesHolding(source, ["globalThis", "global"]);

function isNamed(node: ts.Expression | undefined, names: ReadonlySet<string>): boolean {
  const value = node && skipOuterExpressions(node);
  return value !== undefined && ts.isIdentifier(value) && names.has(value.text);
}

/** The property that `node`, a member access or an element of a pattern, reads of an object with one of `names`. */
export function globalMember(node: ts.Node, names: ReadonlySet<string>): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return isNamed(node.expression, names) ? node.name.text : undefined;
  if (ts.isElementAccessExpression(node))
    return isNamed(node.expression, names) && ts.isStringLiteralLike(node.argumentExpression)
      ? node.argumentExpression.text
      : undefined;
  if (!ts.isBindingElement(node) || !ts.isVariableDeclaration(node.parent.parent)) return undefined;
  const key = node.propertyName ?? node.name;
  const isKey = !node.dotDotDotToken && (ts.isIdentifier(key) || ts.isStringLiteral(key));
  return isKey && isNamed(node.parent.parent.initializer, names) ? key.text : undefined;
}

/** Those of `members` that `source` reads of the global object. */
export function readsOfGlobalObject(source: ts.SourceFile, members: readonly string[]): ReadonlySet<string> {
  const read = new Set<string>();
  if (!members.some((member) => source.text.includes(member))) return read;
  const names = globalObjectNames(source);
  const visit = (node: ts.Node): void => {
    const member = globalMember(node, names);
    if (member !== undefined && members.includes(member)) read.add(member);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return read;
}
