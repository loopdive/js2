// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9324) The method names that a program spells for a call by a parameter: with `pick("trim")` as the only call of
 * `function pick(name) { return (text) => text[name](); }`, `name` is always `"trim"`, as if it stood in the brackets.
 */
import type ts from "typescript";
import {
  hasDynamicScope,
  identifierWritesOf,
  isBindingSiteName,
  isNonReferenceName,
  outermostParenthesized,
} from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";

type SymbolOf = (name: ts.Identifier) => ts.Symbol | undefined;

/** Every node of `root` passes `holds`. */
const every = (root: ts.Node, holds: (node: ts.Node) => boolean): boolean =>
  holds(root) && !api.forEachChild(root, (child) => !every(child, holds));

/** Whether `key` is the computed name of a called method: `object[key](…)`. The method itself goes nowhere else. */
function namesCalledMethod(key: ts.Expression): boolean {
  const inner = outermostParenthesized(key);
  const access = inner.parent;
  if (!api.isElementAccessExpression(access) || access.argumentExpression !== inner) return false;
  const callee = outermostParenthesized(access);
  return api.isCallExpression(callee.parent) && callee.parent.expression === callee;
}

/** Whether only a call gives `parameter` its value: no default, no write, no other binding of its name, no `arguments`. */
function keepsArgument({ name, initializer, dotDotDotToken, parent }: ts.ParameterDeclaration): boolean {
  const { text } = name as ts.Identifier;
  const isOther = (node: ts.Node): boolean =>
    api.isIdentifier(node) && (node.text === "arguments" || (node.text === text && isBindingSiteName(node)));
  return (
    !initializer &&
    !dotDotDotToken &&
    every(
      parent,
      (node) =>
        node === name || (!isOther(node) && !identifierWritesOf(node).some(({ target }) => target.text === text)),
    )
  );
}

/** The function declaration of `parameter`, where all code that can name it stands in its file and no text runs there. */
function ownFunction({
  parent,
}: ts.ParameterDeclaration): (ts.FunctionDeclaration & { name: ts.Identifier }) | undefined {
  if (!api.isFunctionDeclaration(parent) || !parent.name || api.getModifiers(parent)?.length) return undefined;
  const file = parent.getSourceFile();
  if (hasDynamicScope(file) || (parent.parent === file && !api.isExternalModule(file))) return undefined;
  return parent as ts.FunctionDeclaration & { name: ts.Identifier };
}

/** The texts that the calls of the parameter's function pass for it; none where the function is used in another way. */
function namesPassedFor(parameter: ts.ParameterDeclaration, symbolOf: SymbolOf): readonly string[] {
  const fn = ownFunction(parameter);
  const symbol = fn && symbolOf(fn.name);
  if (symbol?.declarations?.length !== 1 || !keepsArgument(parameter)) return [];
  const index = fn!.parameters.indexOf(parameter);
  const names = new Set<string>();
  const isCallWithText = (name: ts.Identifier): boolean => {
    const { parent: call } = name;
    if (!api.isCallExpression(call) || call.expression !== name) return false;
    const passed = call.arguments.slice(0, index + 1);
    const text = passed[index];
    if (!text || !api.isStringLiteralLike(text) || passed.some(api.isSpreadElement)) return false;
    names.add(text.text);
    return true;
  };
  const isKnown = (node: ts.Node): boolean =>
    !api.isIdentifier(node) ||
    node.text !== fn!.name.text ||
    isNonReferenceName(node) ||
    symbolOf(node) !== symbol ||
    isCallWithText(node);
  return every(fn!.getSourceFile(), isKnown) ? [...names] : [];
}

const passedNames = new WeakMap<ts.ParameterDeclaration, readonly string[]>();

/** The names that the source spells for the called method `object[key](…)`, where `key` is a parameter; else none. */
export function spelledMethodNames(key: ts.Expression, symbolOf: SymbolOf): readonly string[] {
  if (!api.isIdentifier(key) || !namesCalledMethod(key)) return [];
  const declarations = symbolOf(key)?.declarations ?? [];
  const [parameter] = declarations;
  if (declarations.length !== 1 || !api.isParameter(parameter!) || !api.isIdentifier(parameter.name)) return [];
  const names = passedNames.get(parameter) ?? namesPassedFor(parameter, symbolOf);
  passedNames.set(parameter, names);
  return names;
}
