// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Runs a program and compares the value of each expression with the type that the file analysis states for it. What the compiler
// proves is left out, because it refuses some of the programs.
import { createRequire } from "node:module";
import typescript from "typescript";
import type { Known } from "../../src/ir/analysis/object-flow/known.ts";
import { knownTypes } from "../../src/ir/analysis/object-flow/known-types.ts";
import { canMeet, INDEX, NUMBERED } from "../../src/ir/analysis/object-flow/objects.ts";
import { type FieldType, type SealedLayout, sealedLayouts } from "../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { wrappedSource } from "../../scripts/lib/wrapped-source.mts";
import { typeName } from "../../scripts/lib/type-view/spots.mts";
import { analyzeMultiSource } from "../../src/checker/index.ts";
import { isStoreTarget } from "../../src/shared/binding-writes.ts";
import { ts } from "../../src/ts-api.ts";

export interface Checked {
  /** How many expressions with a stated type gave a value. */
  readonly reached: number;
  /** One line for each expression whose value has another type. */
  readonly wrong: string[];
  /** What the program throws at its top level. */
  readonly thrown?: unknown;
}

/** An internal function of the package, which js2's copy of the parser leaves out. */
const { isExpressionNode } = typescript as unknown as { isExpressionNode(node: ts.Node): boolean };

/** An expression that is computed, and not a name of something. */
const isValue = (node: ts.Node): node is ts.Expression =>
  isExpressionNode(node) &&
  !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
  !ts.isParenthesizedExpression(node) &&
  !ts.isExpressionWithTypeArguments(node);

/** Whether a call around the expression keeps what it means: `o.m()` would lose `this`, and `x = 1` its target. */
export function canWrap(node: ts.Expression): boolean {
  const { parent } = node;
  // Only a name can be wrapped where it is called, but not where it means a direct `eval`.
  const isCalledName =
    ts.isCallExpression(parent) && !parent.questionDotToken && ts.isIdentifier(node) && node.text !== "eval";
  const isCallee =
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node && !isCalledName;
  const isInChain = ts.isOptionalChain(parent) && parent.expression === node && !parent.questionDotToken;
  const isTemplate = ts.isTaggedTemplateExpression(parent);
  const isName =
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isHeritageClause(parent) ||
    ts.isClassLike(parent) ||
    (ts.isFunctionLike(parent) && parent.name === node);
  const isPlace = ts.isDeleteExpression(parent) || ts.isTypeOfExpression(parent) || isStoreTarget(node);
  const isDirective = ts.isStringLiteral(node) && ts.isExpressionStatement(parent);
  const isNoValue =
    node.kind === ts.SyntaxKind.SuperKeyword ||
    ts.isSpreadElement(node) ||
    ts.isOmittedExpression(node) ||
    ts.isPrivateIdentifier(node);
  return !(isCallee || isInChain || isTemplate || isName || isPlace || isDirective || isNoValue);
}

function holds({ types }: Known, value: unknown): boolean {
  const kind = value === null ? "null" : typeof value;
  return [...types].some((type) => {
    const name = typeof type === "string" ? type : type.name;
    if (name === "int32") return Object.is(value, (value as number) | 0);
    if (name === "whole") return kind === "number";
    if (kind !== "object") return name === kind || (kind === "function" && name === "Function");
    // An object of the file has the name of its class, which can be any.
    const isObject = typeof type !== "string" || /[A-Z]|\[\]/.test(name);
    return isObject && name !== "Function" && Array.isArray(value) === (name === "any[]");
  });
}

/** The text without what `instrument` puts in, and without parentheses. */
const bare = (text: string): string => text.replace(/__check\(\d+,/g, "").replace(/[()]/g, "");

/** The function that `value` stands for in a call: itself, or its method. */
function calledWith(node: ts.Expression, value: unknown): { call: ts.CallExpression; fn: unknown } | undefined {
  const { parent } = node;
  if (ts.isCallExpression(parent) && parent.expression === node) return { call: parent, fn: value };
  const isReceiver = ts.isPropertyAccessExpression(parent) && parent.expression === node && value != null;
  if (!isReceiver || !ts.isIdentifier(parent.name)) return undefined;
  return ts.isCallExpression(parent.parent) && parent.parent.expression === parent
    ? { call: parent.parent, fn: (value as Record<string, unknown>)[parent.name.text] }
    : undefined;
}

/** The names that keys such as `i` and `name + i` can have. */
const isElement = (name: string): boolean => canMeet(INDEX, name) || canMeet(NUMBERED, name);

/**
 * What an object has that its layout does not say; before its constructor is done, fields can still be missing. (#10187) A
 * layout says nothing of elements, which a struct holds elsewhere.
 */
function differsFrom({ fields }: SealedLayout, value: object, isDone: boolean): string | undefined {
  const own = Object.getOwnPropertyDescriptors(value);
  const other = Object.keys(own).find((name) => !isElement(name) && !fields.some((field) => field.name === name));
  if (other) return `has the field ${other}`;
  for (const { name, type } of fields) {
    // Only its class can look at a private field.
    if (name.startsWith("#")) continue;
    if (own[name] ? !own[name].writable : !isDone) continue;
    const held = (value as Record<string, unknown>)[name];
    if (!fits(type, held)) return `has ${String(held)} in ${name}, which is ${type.kind}`;
  }
  return undefined;
}

/** Nothing where one of the layouts says all that the object has; otherwise what the first of them does not say. */
export function differsFromAll(layouts: readonly SealedLayout[], value: object, isDone: boolean): string | undefined {
  const found = layouts.map((layout) => differsFrom(layout, value, isDone));
  return found.every((difference) => difference) ? found[0] : undefined;
}

/** Whether a value of the run has the type. (#10777) An array is one of the language, or a typed one. */
export function fits({ kind, nullable }: FieldType, value: unknown): boolean {
  if (value === undefined) return nullable === "undefined" || nullable === "both";
  if (value === null) return nullable === "null" || nullable === "both";
  if (kind === "int32") return Object.is(value, (value as number) | 0);
  if (kind === "array") return Array.isArray(value) || ArrayBuffer.isView(value);
  const real: string = typeof value;
  return kind === "dynamic" || real === (kind === "instance" ? "object" : kind);
}

const turnsOfTheEventLoop = (): Promise<void> => new Promise((done) => setTimeout(done, 20));

export async function checkClaims(source: string): Promise<Checked> {
  const { entryFile, checker } = analyzeMultiSource({ "./source.js": source }, "./source.js", undefined, {
    allowJs: true,
  });
  const types = knownTypes(entryFile, checker);
  const sealed = sealedLayouts(types);
  const stated: { node: ts.Expression; known: Known }[] = [];
  const visit = (node: ts.Node): void => {
    if (isValue(node) && canWrap(node)) {
      const known = types.expression(node);
      if (!known.open) stated.push({ node, known });
    }
    ts.forEachChild(node, visit);
  };
  visit(entryFile);
  const reached = new Set<number>();
  const wrong = new Set<string>();
  const made = new Map<object, readonly SealedLayout[]>();
  const checkLayout = (value: object, layouts: readonly SealedLayout[], isDone: boolean): void => {
    const difference = differsFromAll(layouts, value, isDone);
    if (difference) wrong.add(`${layouts[0]!.name} ${difference}`);
  };
  const check = (index: number, value: unknown): unknown => {
    const { known, node } = stated[index]!;
    reached.add(index);
    if (!holds(known, value)) {
      const real = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
      wrong.add(`${node.getText()}: ${typeName(known, "expression") || "never"}, but it is ${real}`);
    }
    const called = calledWith(node, value);
    const target = called && sealed.target(called.call);
    if (
      target &&
      typeof called.fn === "function" &&
      bare(String(called.fn)) !== bare(target.getText()).replace(/^static /, "")
    )
      wrong.add(`${called.call.getText()} runs another function`);
    const type = sealed.typeOf(node);
    if (type.kind === "instance" && typeof value === "object" && value !== null) {
      made.set(value, type.layouts);
      checkLayout(value, type.layouts, false);
    }
    return value;
  };
  // The exports are not needed to run a module.
  const wraps = stated.map(({ node }, index) => ({ node, before: `(__check(${index},(`, after: ")))" }));
  const code = wrappedSource(source, wraps).replace(/^export (?:default |\{.*)?/gm, "");
  const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
  const names = ["__check", "require", "module", "exports"];
  const run = ts.isExternalModule(entryFile)
    ? new AsyncFunction(...names, `"use strict"; ${code}`)
    : new Function(...names, code);
  let thrown: unknown;
  try {
    await run(check, createRequire(import.meta.url), { exports: {} }, {});
  } catch (error) {
    thrown = error;
  }
  await turnsOfTheEventLoop();
  for (const [value, layouts] of made) checkLayout(value, layouts, true);
  return { reached: reached.size, wrong: [...wrong], thrown };
}
