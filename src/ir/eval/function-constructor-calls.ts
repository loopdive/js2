// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The function constructors as values, and calls of one that no global names: `GeneratorFunction`, `AsyncFunction` and
 * `AsyncGeneratorFunction` (§27.3, §27.7, §27.4), which a program reaches as the `constructor` of a function's
 * prototype, and `Function` where it is reached in that way.
 *
 * Which constructor a callee holds is a guess from the first value its variable gets, or from its name. The written code
 * compares the callee with the realm's constructor of that kind, so a wrong one costs nothing.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { hasAsyncModifier } from "../async/promise-delay.js";
import { type EvalRewrite, heldAtScriptStart } from "./eval-rewrite.js";
import { functionOfKeyword } from "./function-at-script-start.js";
import { argumentTexts, type FunctionKeyword, type FunctionSite } from "./function-site-texts.js";
import { guardedCall } from "./guarded-eval-call.js";
import { hidesGlobal } from "./sloppy-function-call.js";

/** The keyword of the functions that the callee of `call` is likely to make, and the constant texts it gets. */
export function heldConstructorTexts(
  call: FunctionSite,
): { readonly keyword: FunctionKeyword; readonly texts: readonly string[] } | undefined {
  const callee = skipOuterExpressions(call.expression);
  // The call of another callee may need the receiver.
  if (!ts.isNewExpression(call) && (call.questionDotToken || !isBareName(callee))) return undefined;
  const keyword = keywordOfConstructor(callee);
  const texts = keyword && argumentTexts(call, true);
  return texts && { keyword, texts };
}

const isBareName = (callee: ts.Expression): boolean =>
  ts.isIdentifier(callee) && !ts.findAncestor(callee, ts.isWithStatement);

/** What `new GF("yield 1")` or `GF("yield 1")` becomes; undefined where `call` is none, or its function is not known. */
export function functionConstructorCall(call: FunctionSite, rewrite: EvalRewrite): string | undefined {
  const held = heldConstructorTexts(call);
  if (!held) return undefined;
  const file = call.getSourceFile();
  const made = functionOfHeld(held.keyword, held.texts, file, rewrite);
  return made && guardedCall(call, functionConstructor(held.keyword, file, rewrite), made);
}

/** What the constructor of `keyword` makes of `texts`, or the throw of its SyntaxError; undefined where neither is known. */
export function functionOfHeld(
  keyword: FunctionKeyword,
  texts: readonly string[],
  file: ts.SourceFile,
  rewrite: EvalRewrite,
): string | undefined {
  const made = functionOfKeyword(keyword, texts, file, rewrite);
  if (made !== "error") return made;
  return hidesGlobal(file, "SyntaxError") ? undefined : throwsSyntaxError(rewrite);
}

/** The name of the realm's constructor of `keyword`. The global's name, where it has one, tells the realm which it holds. */
export const functionConstructor = (keyword: FunctionKeyword, file: ts.SourceFile, rewrite: EvalRewrite): string =>
  heldAtScriptStart(
    rewrite,
    KEYS[keyword],
    keyword === "function" && !hidesGlobal(file, "Function") ? "Function" : `(${keyword}() {}).constructor`,
  );

const throwsSyntaxError = (rewrite: EvalRewrite): string =>
  `(() => { throw new ${heldAtScriptStart(rewrite, "SyntaxError", "SyntaxError")}("Invalid function text"); })()`;

const KEYS: Readonly<Record<FunctionKeyword, string>> = {
  function: "Function",
  "function*": "GeneratorFunction",
  "async function": "AsyncFunction",
  "async function*": "AsyncGeneratorFunction",
};

const KEYWORDS = Object.keys(KEYS) as readonly FunctionKeyword[];

/** The keyword of the functions that the constructor in `value` makes. */
export const keywordOfConstructor = (value: ts.Expression): FunctionKeyword | undefined =>
  keywordByFunction(value) ?? keywordByName(value);

/** (#9264) By the constructor's own name, which a program gives the variable that holds it. */
const keywordByName = (value: ts.Expression): FunctionKeyword | undefined =>
  KEYWORDS.find((keyword) => keyword !== "function" && ts.isIdentifier(value) && value.text === KEYS[keyword]);

/** By the function whose `constructor` it is. */
function keywordByFunction(value: ts.Expression): FunctionKeyword | undefined {
  const read = firstValue(value);
  if (!read || !ts.isPropertyAccessExpression(read) || read.name.text !== "constructor") return undefined;
  const object = firstValue(read.expression);
  const fn = object && ts.isCallExpression(object) && isGetPrototypeOf(object) ? object.arguments[0] : object;
  const made = fn && (ts.isExpression(fn) ? firstValue(fn) : fn);
  if (!made || !(ts.isFunctionExpression(made) || ts.isFunctionDeclaration(made) || ts.isArrowFunction(made)))
    return undefined;
  return `${hasAsyncModifier(made) ? "async " : ""}function${made.asteriskToken ? "*" : ""}`;
}

const isGetPrototypeOf = ({ expression }: ts.CallExpression): boolean =>
  ts.isPropertyAccessExpression(expression) && expression.name.text === "getPrototypeOf";

type FirstValue = ts.Expression | ts.FunctionDeclaration;

/** What `value` is, or the first value of the variable it names, whatever its scope. */
function firstValue(value: ts.Expression): FirstValue | undefined {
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
  // No other file reads a `constructor`.
  if (/\.constructor\b/.test(file.text)) collectFirstValues(file, values);
  firstValues.set(file, values);
  return values;
}

function collectFirstValues(node: ts.Node, values: Map<string, FirstValue>): void {
  const value = ts.isFunctionDeclaration(node) ? node : ts.isVariableDeclaration(node) ? node.initializer : undefined;
  const name = value && (node as ts.FunctionDeclaration | ts.VariableDeclaration).name;
  if (name && ts.isIdentifier(name) && !values.has(name.text)) values.set(name.text, value);
  ts.forEachChild(node, (child) => collectFirstValues(child, values));
}
