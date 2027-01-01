// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9324) The names that a program passes for a parameter: with `pick("trim")` as the only call of
 * `function pick(name) { return (text) => text[name](); }`, `name` is always `"trim"`, as if it stood in the brackets.
 */
import type ts from "typescript";
import {
  hasDynamicScope,
  identifierWritesOf,
  isBindingSiteName,
  outermostParenthesized,
} from "../../../shared/binding-writes.js";
import { referencesTo } from "../../../shared/callee-name-index.js";
import { anyNode } from "../../../shared/identifier-positions.js";
import { ts as api } from "../../../ts-api.js";
import { hasModifier } from "./source-index.js";

type SymbolOf = (name: ts.Identifier) => ts.Symbol | undefined;

/** The most names that count as spelled: an access tests for each of them, and more would cost more than they give. */
const MOST_NAMES = 8;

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
    api.isIdentifier(node) &&
    node !== name &&
    (node.text === "arguments" || (node.text === text && isBindingSiteName(node)));
  const writes = (node: ts.Node): boolean => identifierWritesOf(node).some(({ target }) => target.text === text);
  return !initializer && !dotDotDotToken && !anyNode(parent, (node) => isOther(node) || writes(node));
}

/** The name of the function declaration that has `parameter`, where all code that can use it stands in its file. */
function ownFunctionName({ parent }: ts.ParameterDeclaration): ts.Identifier | undefined {
  if (!api.isFunctionDeclaration(parent) || hasModifier(parent, api.ModifierFlags.Export)) return undefined;
  const file = parent.getSourceFile();
  const isGlobal = parent.parent === file && !api.isExternalModule(file);
  return isGlobal || hasDynamicScope(file) ? undefined : parent.name;
}

/** The argument that a call at `at` passes for the parameter `index`, where no spread can move it. */
export function placedArgument(at: ts.Node, index: number): ts.Expression | undefined {
  const upTo = (at as Partial<ts.CallExpression>).arguments?.slice(0, index + 1);
  return upTo?.some(api.isSpreadElement) ? undefined : upTo?.[index];
}

/** The text that `use` of a function's name passes for its parameter `index`; none where it is no such call. */
function textPassed(use: ts.Identifier, index: number): string | undefined {
  const { parent: call } = use;
  if (!api.isCallExpression(call) || call.expression !== use) return undefined;
  const text = placedArgument(call, index);
  return text && api.isStringLiteralLike(text) ? text.text : undefined;
}

/** The texts that the calls of the parameter's function pass for it; none where the function is used in another way. */
function namesPassedFor(parameter: ts.ParameterDeclaration, symbolOf: SymbolOf): readonly string[] {
  const name = ownFunctionName(parameter);
  const symbol = name && symbolOf(name);
  if (symbol?.declarations?.length !== 1 || !keepsArgument(parameter)) return [];
  const index = parameter.parent.parameters.indexOf(parameter);
  const uses = referencesTo(name!.text, name!.getSourceFile()).filter((use) => (symbolOf(use) ?? symbol) === symbol);
  const names = new Set(uses.map((use) => textPassed(use, index)));
  return names.size > MOST_NAMES || names.has(undefined) ? [] : ([...names] as string[]);
}

const passedNames = new WeakMap<ts.ParameterDeclaration, readonly string[]>();

/**
 * (#9190) `namesPassed` for the called method `object[key](…)` alone, which a build with `guardKeys` takes for spelled:
 * what another access finds could be handed on.
 */
export const spelledMethodNames = (key: ts.Expression, symbolOf: SymbolOf): readonly string[] =>
  namesCalledMethod(key) ? namesPassed(key, symbolOf) : [];

/** The names that the source passes for `key`, where that is a parameter; else none. */
export function namesPassed(key: ts.Expression, symbolOf: SymbolOf): readonly string[] {
  if (!api.isIdentifier(key)) return [];
  const declarations = symbolOf(key)?.declarations ?? [];
  const [parameter] = declarations;
  if (declarations.length !== 1 || !api.isParameter(parameter!) || !api.isIdentifier(parameter.name)) return [];
  const names = passedNames.get(parameter) ?? namesPassedFor(parameter, symbolOf);
  passedNames.set(parameter, names);
  return names;
}
