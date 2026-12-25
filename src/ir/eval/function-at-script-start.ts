// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The function that constant texts make (§20.2.1.1.1), whose scope is the global one. */
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { textMark } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { type EvalRewrite, runAtScriptStart } from "./eval-rewrite.js";
import { functionLeavingItsScope } from "./function-site-texts.js";
import { withOwnEvals } from "./nested-eval-texts.js";
import { hasOtherMeaningInCaller } from "./text-at-call.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/**
 * The function that `texts` make. One that may not run as a script of its own stands at the script's start. Strict code
 * cannot hold it, so there it stays a script of its own, with its evals written.
 */
export function functionOfTexts(texts: readonly string[], rewrite: EvalRewrite): string {
  const declaration = rewrite.facts.isOnlyScript ? functionLeavingItsScope(texts) : undefined;
  const code = declaration && withOwnEvals(declaration.getText(), rewrite, true);
  const asked = (pieces: readonly string[]) => `Function(${pieces.map((text) => JSON.stringify(text)).join(", ")})`;
  if (code === undefined || hasDirectEval(code)) return asked(texts);
  const text = declaration!.getText();
  if (!hasUseStrictPrologue(rewrite.file.statements)) {
    const expression = code.replace("function anonymous", `function ${textMark(text)}`);
    return runAtScriptStart(rewrite, `({ anonymous: ${expression} }).anonymous`);
  }
  // The names the rewrite makes are the entry's, which no other script reads.
  const head = text.slice(0, declaration!.body!.getStart() - declaration!.getStart() + "{\n".length);
  if (code === text || !code.startsWith(head) || code.includes(WRITTEN_NAME_PREFIX)) return asked(texts);
  return asked([...texts.slice(0, -1), textMark(text) + code.slice(head.length, -2)]);
}

const hasDirectEval = (text: string): boolean =>
  hasOtherMeaningInCaller(ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
