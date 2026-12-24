// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The function that constant texts make (§20.2.1.1.1), whose scope is the global one. */
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { textMark } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { type EvalRewrite, runAtScriptStart } from "./eval-rewrite.js";
import { functionLeavingItsScope } from "./literal-dynamic-code.js";
import { withOwnEvals } from "./nested-eval-texts.js";
import { hasOtherMeaningInCaller } from "./text-at-call.js";

/** The function that `texts` make. One that may not run as a script of its own stands at the script's start. */
export function functionOfTexts(texts: readonly string[], file: ts.SourceFile, rewrite: EvalRewrite): string {
  const { isOnlyScript, mayReplaceEval } = rewrite.facts;
  const canStandThere = isOnlyScript && !hasUseStrictPrologue(file.statements);
  const declaration = !canStandThere ? undefined : functionLeavingItsScope(texts);
  const code = declaration && withOwnEvals(declaration.getText(), mayReplaceEval, true);
  if (code === undefined || hasDirectEval(code))
    return `Function(${texts.map((text) => JSON.stringify(text)).join(", ")})`;
  const expression = code.replace("function anonymous", `function ${textMark(declaration!.getText())}`);
  return runAtScriptStart(rewrite, `({ anonymous: ${expression} }).anonymous`);
}

const hasDirectEval = (text: string): boolean =>
  hasOtherMeaningInCaller(ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
