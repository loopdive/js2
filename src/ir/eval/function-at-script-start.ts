// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The function that constant texts make (§20.2.1.1.1), whose scope is the global one. */
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { textMark } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { endsExpectedArguments } from "../functions/parameter-entry-bindings.js";
import { type EvalRewrite, runAtScriptStart } from "./eval-rewrite.js";
import { fitsProgram } from "./expected-texts.js";
import type { FunctionKeyword } from "./function-kinds.js";
import {
  certainDeclaration,
  declarationOfTexts,
  functionLeavingItsScope,
  hasFunctionText,
  sourceTextOfTexts,
} from "./function-site-texts.js";
import { leavesOwnScope, propertiesBeside } from "./function-text-scope.js";
import { ABORT } from "./guarded-eval-call.js";
import { withOwnEvals } from "./nested-eval-texts.js";
import { sloppyFunctionCall } from "./sloppy-function-call.js";
import { declarationOf, holdsTemplate, parsedText, withoutTemplates } from "./templates-of-run.js";
import { hasOtherMeaningInCaller } from "./text-at-call.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** The function that `Function(…texts)` makes. */
export const functionOfTexts = (texts: readonly string[], rewrite: EvalRewrite): string =>
  functionWithTemplates(texts, rewrite) ?? placedFunction(texts, rewrite) ?? callOfFunction(texts);

/**
 * One whose text holds a tagged template stands in the program, which gives each run of `Function` its template objects.
 * Undefined where a template is left, which all runs would share.
 */
function functionWithTemplates(texts: readonly string[], rewrite: EvalRewrite): string | undefined {
  if (!rewrite.facts.isOnlyScript || !holdsTemplate(sourceTextOfTexts(texts, "function"))) return undefined;
  const made = functionOfKeyword("function", texts, rewrite);
  return made === undefined || made === "error" || holdsTemplate(made) ? undefined : made;
}

/** The same for texts that are a guess: undefined where the program has no such function, and cannot refuse them. */
export const functionOfGuess = (texts: readonly string[], rewrite: EvalRewrite): string | undefined =>
  fitsProgram(sourceTextOfTexts(texts, "function"))
    ? (placedFunction(texts, rewrite) ??
      (hasFunctionText(texts, propertiesBeside(rewrite.file))
        ? callOfFunction(texts)
        : uncallableFunction(texts, rewrite)))
    : undefined;

/**
 * A function that may not run as a script of its own stands at the script's start. Strict code cannot hold it, so there
 * it stays a script of its own, with its evals written. Undefined for any other function, and where neither is possible.
 */
function placedFunction(texts: readonly string[], rewrite: EvalRewrite): string | undefined {
  const declaration = rewrite.facts.isOnlyScript ? functionLeavingItsScope(texts) : undefined;
  if (!declaration) return undefined;
  if (hasUseStrictPrologue(rewrite.file.statements)) {
    const written = textsWithOwnEvals(declaration, texts, rewrite);
    return written && callOfFunction(written);
  }
  const expression = functionExpression(declaration, texts, "function", rewrite);
  return expression === undefined ? undefined : runAtScriptStart(rewrite, expression);
}

/** The call of `Function` with constant arguments, whose function is a script of its own. */
const callOfFunction = (texts: readonly string[]): string =>
  `Function(${texts.map((text) => JSON.stringify(text)).join(", ")})`;

/**
 * A function with the length and the text of the one that `texts` make, which has no place in the program: it exists,
 * and a call of it aborts, as one of dynamic code without a source does. Undefined where the texts may make none.
 */
function uncallableFunction(texts: readonly string[], { facts }: EvalRewrite): string | undefined {
  const declaration = certainDeclaration(texts, facts.isValidScript);
  if (!declaration) return undefined;
  const { parameters } = declaration;
  const optional = parameters.findIndex(endsExpectedArguments);
  const names = parameters.slice(0, optional < 0 ? undefined : optional).map((_, at) => `${WRITTEN_NAME_PREFIX}${at}`);
  const mark = textMark(sourceTextOfTexts(texts, "function"));
  return `({ anonymous: function ${mark}(${names.join(", ")}) { ${ABORT}; } }).anonymous`;
}

/**
 * The function that another constructor makes of `texts`, whose functions start with `keyword`; "error" where it
 * throws a SyntaxError, and undefined where the function is not known. Strict code gets the sloppy function from a text
 * of the built-in `Function`.
 */
export function functionOfKeyword(
  keyword: FunctionKeyword,
  texts: readonly string[],
  rewrite: EvalRewrite,
): string | "error" | undefined {
  const declaration = declarationOfTexts(texts, keyword);
  if (typeof declaration !== "object") return declaration;
  const expression = functionExpression(declaration, texts, keyword, rewrite);
  if (expression === undefined || !rewrite.facts.isValidScript(expression)) return undefined;
  const { file } = rewrite;
  if (!hasUseStrictPrologue(file.statements)) return runAtScriptStart(rewrite, expression);
  return leavesOwnScope(parsedText(expression), propertiesBeside(file))
    ? undefined
    : sloppyFunctionCall(file, rewrite, `return ${expression}`);
}

/** The declaration as an expression, which does not bind its name; undefined where a direct eval of it has no lowering. */
function functionExpression(
  declaration: ts.FunctionDeclaration,
  texts: readonly string[],
  keyword: FunctionKeyword,
  rewrite: EvalRewrite,
): string | undefined {
  const written = withoutTemplates(withOwnEvals(declaration.getText(), rewrite, "function"), rewrite, "function");
  if (hasDirectEval(written.text)) return undefined;
  const mark = textMark(sourceTextOfTexts(texts, keyword));
  const code = written.text.replace(`${keyword} anonymous`, () => `${keyword} ${mark}`);
  const made = `({ anonymous: ${code} }).anonymous`;
  return written.names.length > 0 ? `(() => { ${declarationOf(written)}return ${made}; })()` : made;
}

/** `texts` whose body has its evals written; undefined where one has no lowering or the parameters hold one. */
function textsWithOwnEvals(
  declaration: ts.FunctionDeclaration,
  texts: readonly string[],
  rewrite: EvalRewrite,
): readonly string[] | undefined {
  const text = declaration.getText();
  const code = withOwnEvals(text, rewrite, "function");
  const head = text.slice(0, declaration.body!.getStart() - declaration.getStart() + "{\n".length);
  if (code === text || !code.startsWith(head) || hasDirectEval(code)) return undefined;
  return [...texts.slice(0, -1), textMark(sourceTextOfTexts(texts, "function")) + code.slice(head.length, -2)];
}

const hasDirectEval = (text: string): boolean => hasOtherMeaningInCaller(parsedText(text));
