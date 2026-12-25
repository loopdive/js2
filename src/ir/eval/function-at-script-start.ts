// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The function that constant texts make (§20.2.1.1.1), whose scope is the global one. */
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { textMark } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { type EvalRewrite, runAtScriptStart } from "./eval-rewrite.js";
import { functionLeavingItsScope, hasFunctionText, parsedFunction } from "./function-site-texts.js";
import { ABORT } from "./guarded-eval-call.js";
import { withOwnEvals } from "./nested-eval-texts.js";
import { hasOtherMeaningInCaller } from "./text-at-call.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/**
 * The function that `texts` make. One that may not run as a script of its own stands at the script's start. Undefined
 * where the program has no place for it.
 */
export function functionOfTexts(
  texts: readonly string[],
  file: ts.SourceFile,
  rewrite: EvalRewrite,
): string | undefined {
  const { isOnlyScript, mayReplaceEval } = rewrite.facts;
  const canStandThere = isOnlyScript && !hasUseStrictPrologue(file.statements);
  const declaration = !canStandThere ? undefined : functionLeavingItsScope(texts);
  const code = declaration && withOwnEvals(declaration.getText(), mayReplaceEval, true);
  if (code === undefined || hasDirectEval(code)) return hasFunctionText(texts) ? callOfFunction(texts) : undefined;
  const expression = code.replace("function anonymous", `function ${textMark(declaration!.getText())}`);
  return runAtScriptStart(rewrite, `({ anonymous: ${expression} }).anonymous`);
}

/**
 * A function with the length and the text of the one that `texts` make, which has no place in the program: it exists,
 * and a call of it aborts, as one of dynamic code without a source does. Undefined where the texts may make none.
 */
export function uncallableFunction(texts: readonly string[]): string | undefined {
  const declaration = parsedFunction(texts);
  if (!declaration) return undefined;
  const { parameters } = declaration;
  const optional = parameters.findIndex(({ initializer, dotDotDotToken }) => initializer ?? dotDotDotToken);
  const names = parameters.slice(0, optional < 0 ? undefined : optional).map((_, at) => `${WRITTEN_NAME_PREFIX}${at}`);
  return `({ anonymous: function ${textMark(declaration.getText())}(${names.join(", ")}) { ${ABORT}; } }).anonymous`;
}

/** The call of `Function` with constant arguments, whose function is a script of its own. */
export const callOfFunction = (texts: readonly string[]): string =>
  `Function(${texts.map((text) => JSON.stringify(text)).join(", ")})`;

const hasDirectEval = (text: string): boolean =>
  hasOtherMeaningInCaller(ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
