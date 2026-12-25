// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The literal direct evals of an eval text written into it, where they declare nothing: such a text needs only the
 * scopes around its call, which an arrow function there has.
 */
import { ts } from "../../ts-api.js";
import { applyEdits, type TextEdit } from "../../shared/written-over-source.js";
import { completionEdits } from "./eval-completion.js";
import { callReplacement, guardedEvalCall } from "./guarded-eval-call.js";
import { evalTextSite, INVALID_TEXT, isValidEvalSite, literalEvalSite, rejectsEvalSite } from "./literal-eval-site.js";

/**
 * `text` with those evals written, each a call that asks what `eval` holds where code `mayReplaceEval`. Those in a
 * function stay, for its `toString` would show them, except in the one declaration of a text that `isFunction`: that
 * one answers the text it had (`textMark`).
 */
export function withOwnEvals(text: string, mayReplaceEval: boolean, isFunction: boolean): string {
  if (!text.includes("eval")) return text;
  const file = ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && !(isFunction && node === file.statements[0])) return;
    const inlined = ts.isCallExpression(node) ? ownText(node, mayReplaceEval) : undefined;
    if (inlined === undefined) {
      ts.forEachChild(node, visit);
      return;
    }
    const call = node as ts.CallExpression;
    edits.push(callReplacement(call, mayReplaceEval ? guardedEvalCall(call, inlined, false) : inlined));
  };
  visit(file);
  return applyEdits(text, edits);
}

/** Whether the code around the outer eval, which `ownText` does not see, may say if `text` is valid. */
const asksCaller = (text: string): boolean => /\bsuper\b|\btarget\b|[#\\]/.test(text);

function ownText(call: ts.CallExpression, mayReplaceEval: boolean): string | undefined {
  const literal = literalEvalSite(call);
  if (literal && !asksCaller(literal.text) && rejectsEvalSite(call, literal)) return INVALID_TEXT;
  const site = literal?.direct
    ? evalTextSite(call, true, withOwnEvals(literal.text, mayReplaceEval, false))
    : undefined;
  if (!site || !isValidEvalSite(site)) return undefined;
  const { varNames, blockFunctionNames } = site.names;
  if (!site.script.evalIsStrict && varNames.size + blockFunctionNames.size > 0) return undefined;
  return `(() => {${completionEdits(site.script, true, { hoisted: [], edits: [] })}\n})()`;
}
