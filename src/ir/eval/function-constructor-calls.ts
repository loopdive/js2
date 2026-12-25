// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The function constructors as values, and calls of one that no global names: `GeneratorFunction`, `AsyncFunction` and
 * `AsyncGeneratorFunction` (§27.3, §27.7, §27.4), which a program reaches as the `constructor` of a function's
 * prototype, and `Function` where it is reached in that way.
 *
 * Which constructor a callee holds is what the trial run sees (`reached-texts.ts`), and where that did not get to the call,
 * or for a class's heritage, a guess from the first value its variable gets or from its name. The written code compares it with the realm's constructor of
 * that kind, so a wrong one costs nothing.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { hasAsyncModifier } from "../async/promise-delay.js";
import { withConvertedArguments } from "./converted-function-call.js";
import { type EvalRewrite, heldAtScriptStart, throwsSyntaxError } from "./eval-rewrite.js";
import { firstValue } from "./first-values.js";
import { functionOfKeyword } from "./function-at-script-start.js";
import { CONSTRUCTOR_NAMES, type FunctionKeyword } from "./function-kinds.js";
import { argumentTexts, type FunctionSite } from "./function-site-texts.js";
import { CALLEE, guardedCall } from "./guarded-eval-call.js";
import { reachedTexts } from "./reached-texts.js";
import { hidesGlobal } from "./sloppy-function-call.js";

interface HeldConstructorTexts {
  readonly keywords: ReadonlySet<FunctionKeyword>;
  readonly texts: readonly (readonly string[])[];
  readonly constant: boolean;
}

/**
 * The keywords of the functions that the callee of `call` is likely to make, and the lists of texts it may get: one
 * where they are `constant`.
 */
export function heldConstructorTexts(call: FunctionSite): HeldConstructorTexts | undefined {
  const callee = skipOuterExpressions(call.expression);
  // The call of another callee may need the receiver.
  if (!ts.isNewExpression(call) && (call.questionDotToken || !isBareName(callee))) return undefined;
  // `converted-function-call.ts` takes the calls of the global by its name.
  if (namesFunction(callee)) return undefined;
  const { keywords: reached, texts } = reachedTexts(call);
  const first = reached.size ? undefined : keywordOfConstructor(callee);
  const keywords = first ? new Set([first]) : reached;
  if (keywords.size === 0) return undefined;
  const constant = argumentTexts(call, true);
  return {
    keywords,
    texts: constant ? [constant] : texts,
    constant: constant !== undefined,
  };
}

const namesFunction = (node: ts.Node): boolean => ts.isIdentifier(node) && node.text === "Function";

const isBareName = (callee: ts.Expression): boolean =>
  ts.isIdentifier(callee) && !ts.findAncestor(callee, ts.isWithStatement);

/** What `new GF("yield 1")` or `GF("yield 1")` becomes; undefined where `call` is none, or its function is not known. */
export function functionConstructorCall(call: FunctionSite, rewrite: EvalRewrite): string | undefined {
  const held = heldConstructorTexts(call);
  if (!held) return undefined;
  const file = call.getSourceFile();
  const arms = [...held.keywords].flatMap((keyword) => {
    const make = (texts: readonly string[]) => functionOfHeld(keyword, texts, file, rewrite);
    const inlined = held.constant ? make(held.texts[0]!) : withConvertedArguments(call, held.texts, make, CALLEE);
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
    CONSTRUCTOR_NAMES[keyword],
    keyword === "function" && !hidesGlobal(file, "Function") ? "Function" : `(${keyword}() {}).constructor`,
  );

const KEYWORDS = Object.keys(CONSTRUCTOR_NAMES) as readonly FunctionKeyword[];

/** The keyword of the functions that the constructor in `value` makes. */
export const keywordOfConstructor = (value: ts.Expression): FunctionKeyword | undefined =>
  keywordByFunction(value) ?? keywordByName(value);

/** (#9264) By the constructor's own name, which a program gives the variable that holds it. */
const keywordByName = (value: ts.Expression): FunctionKeyword | undefined =>
  KEYWORDS.find(
    (keyword) => keyword !== "function" && ts.isIdentifier(value) && value.text === CONSTRUCTOR_NAMES[keyword],
  );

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
