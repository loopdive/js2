// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The function that constant texts make (§20.2.1.1.1), whose scope is the global one. */
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { textMark } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { type EvalRewrite, runAtScriptStart } from "./eval-rewrite.js";
import type { FunctionKeyword } from "./function-kinds.js";
import { declarationOfTexts, functionLeavingItsScope, sourceTextOfTexts } from "./function-site-texts.js";
import { leavesOwnScope, propertiesBeside } from "./function-text-scope.js";
import { withOwnEvals } from "./nested-eval-texts.js";
import { sloppyFunctionCall } from "./sloppy-function-call.js";
import { hasOtherMeaningInCaller } from "./text-at-call.js";

/**
 * The function that `Function(…texts)` makes. One that may not run as a script of its own stands at the script's start.
 * Strict code cannot hold it, so there it stays a script of its own, with its evals written.
 */
export function functionOfTexts(texts: readonly string[], rewrite: EvalRewrite): string {
  const asked = (pieces: readonly string[]) => `Function(${pieces.map((text) => JSON.stringify(text)).join(", ")})`;
  const declaration = rewrite.facts.isOnlyScript ? functionLeavingItsScope(texts) : undefined;
  if (!declaration) return asked(texts);
  if (hasUseStrictPrologue(rewrite.file.statements)) return asked(textsWithOwnEvals(declaration, texts, rewrite));
  const expression = functionExpression(declaration, texts, "function", rewrite);
  return expression === undefined ? asked(texts) : runAtScriptStart(rewrite, expression);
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
  const code = withOwnEvals(declaration.getText(), rewrite, "function");
  if (hasDirectEval(code)) return undefined;
  const mark = textMark(sourceTextOfTexts(texts, keyword));
  return `({ anonymous: ${code.replace(`${keyword} anonymous`, () => `${keyword} ${mark}`)} }).anonymous`;
}

/** `texts`, whose body has its evals written where they all have a lowering and the parameters hold none. */
function textsWithOwnEvals(
  declaration: ts.FunctionDeclaration,
  texts: readonly string[],
  rewrite: EvalRewrite,
): readonly string[] {
  const text = declaration.getText();
  const code = withOwnEvals(text, rewrite, "function");
  const head = text.slice(0, declaration.body!.getStart() - declaration.getStart() + "{\n".length);
  if (code === text || !code.startsWith(head) || hasDirectEval(code)) return texts;
  return [...texts.slice(0, -1), textMark(sourceTextOfTexts(texts, "function")) + code.slice(head.length, -2)];
}

const hasDirectEval = (text: string): boolean => hasOtherMeaningInCaller(parsedText(text));

const parsedText = (text: string): ts.SourceFile =>
  ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
