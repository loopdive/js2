// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The function constructors as values, and calls of one that no global names: `GeneratorFunction`, `AsyncFunction` and
 * `AsyncGeneratorFunction` (§27.3, §27.7, §27.4), which a program reaches as the `constructor` of a function's
 * prototype, and `Function` where it is reached in that way.
 *
 * Which constructor a callee holds is a guess from the first value its variable gets, from its name, or (#9279) from each
 * element of the list a loop gives it. The written code compares the callee with the realm's constructor of that kind, so
 * a wrong one costs nothing.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { hasAsyncModifier } from "../async/promise-delay.js";
import { type EvalRewrite, heldAtScriptStart } from "./eval-rewrite.js";
import { firstValue, listedValues } from "./first-values.js";
import { functionOfKeyword } from "./function-at-script-start.js";
import { argumentTexts, type FunctionKeyword, type FunctionSite } from "./function-site-texts.js";
import { guardedCall } from "./guarded-eval-call.js";
import { hidesGlobal } from "./sloppy-function-call.js";

/** The keywords of the functions that the callee of `call` is likely to make, and the constant texts it gets. */
export function heldConstructorTexts(
  call: FunctionSite,
): { readonly keywords: ReadonlySet<FunctionKeyword>; readonly texts: readonly string[] } | undefined {
  const callee = skipOuterExpressions(call.expression);
  // The call of another callee may need the receiver.
  if (!ts.isNewExpression(call) && (call.questionDotToken || !isBareName(callee))) return undefined;
  // `converted-function-call.ts` takes the calls of the global by its name.
  if (namesFunction(callee)) return undefined;
  const listed = ts.isIdentifier(callee) ? listedValues(callee) : [];
  const keywords = new Set((listed.length ? listed : [callee]).flatMap((value) => keywordOfCallee(value) ?? []));
  const texts = keywords.size ? argumentTexts(call, true) : undefined;
  return texts && { keywords, texts };
}

const namesFunction = (node: ts.Node): boolean => ts.isIdentifier(node) && node.text === "Function";

const keywordOfCallee = (value: ts.Expression): FunctionKeyword | undefined =>
  namesFunction(firstValue(value) ?? skipOuterExpressions(value)) ? "function" : keywordOfConstructor(value);

const isBareName = (callee: ts.Expression): boolean =>
  ts.isIdentifier(callee) && !ts.findAncestor(callee, ts.isWithStatement);

/** What `new GF("yield 1")` or `GF("yield 1")` becomes; undefined where `call` is none, or its function is not known. */
export function functionConstructorCall(call: FunctionSite, rewrite: EvalRewrite): string | undefined {
  const held = heldConstructorTexts(call);
  if (!held) return undefined;
  const file = call.getSourceFile();
  const arms = [...held.keywords].flatMap((keyword) => {
    const inlined = functionOfHeld(keyword, held.texts, file, rewrite);
    return inlined === undefined ? [] : [{ builtIn: functionConstructor(keyword, file, rewrite), inlined }];
  });
  return arms.length ? guardedCall(call, arms) : undefined;
}

/** What the constructor of `keyword` makes of `texts`, or the throw of its SyntaxError; undefined where neither is known. */
export function functionOfHeld(
  keyword: FunctionKeyword,
  texts: readonly string[],
  file: ts.SourceFile,
  rewrite: EvalRewrite,
): string | undefined {
  const made = functionOfKeyword(keyword, texts, rewrite);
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
