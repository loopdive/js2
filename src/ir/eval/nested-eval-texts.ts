// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The literal evals of an eval text written into it, where they declare nothing: a direct one needs only the scopes
 * around its call, which an arrow function there has, and one by a name that holds `eval` the global scope alone.
 */
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { applyEdits, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { type EvalRewrite, runAtScriptStart } from "./eval-rewrite.js";
import { mayCallHeldEval, namesHoldingEval } from "./eval-value-calls.js";
import { callReplacement, guardedEvalCall } from "./guarded-eval-call.js";
import { arrowBodyOf, runInPlace } from "./inlined-text.js";
import { INVALID_TEXT } from "./invalid-text.js";
import {
  evalTextSite,
  type EvalTextSite,
  isValidEvalSite,
  literalEvalSite,
  rejectsEvalSite,
} from "./literal-eval-site.js";
import { meansTheSameStrict } from "./strict-eval-text.js";
import { hasOtherMeaningInCaller } from "./text-at-call.js";

/**
 * `text` with those evals written, each a call that asks what `eval` holds where code may replace it. Those in a
 * function stay, for its `toString` would show them, except in the one declaration of a text that `isFunction`: that
 * one answers the text it had (`textMark`).
 */
export function withOwnEvals(text: string, rewrite: EvalRewrite, isFunction: boolean): string {
  if (!text.includes("eval")) return text;
  const file = ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const holders = rewrite.facts.isOnlyScript ? namesHoldingEval(file) : new Set<string>();
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && !(isFunction && node === file.statements[0])) return;
    const written = ts.isCallExpression(node) ? writtenEval(node, holders, rewrite) : undefined;
    if (written === undefined) ts.forEachChild(node, visit);
    else edits.push(callReplacement(node as ts.CallExpression, written));
  };
  visit(file);
  return applyEdits(text, edits);
}

function writtenEval(call: ts.CallExpression, holders: ReadonlySet<string>, rewrite: EvalRewrite): string | undefined {
  const direct = directRun(call, rewrite);
  if (direct !== undefined) return rewrite.facts.mayReplaceEval ? guardedEvalCall(call, direct, false) : direct;
  const held = mayCallHeldEval(call, holders) ? heldRun(call, rewrite) : undefined;
  return held === undefined ? undefined : guardedEvalCall(call, held, false);
}

const NO_DECLARATIONS = { hoisted: [], edits: [] };

/** The run of a literal text of a direct eval: its scopes are those of the call. */
function directRun(call: ts.CallExpression, rewrite: EvalRewrite): string | undefined {
  const literal = literalEvalSite(call);
  if (!literal) return undefined;
  return runOf(call, literal.text, literal.direct, rewrite, ({ script }) =>
    literal.direct ? runInPlace(script, true, NO_DECLARATIONS) : undefined,
  );
}

/** The run of a literal text by a held `eval`: a function of the script, which may be strict where the text is not. */
function heldRun(call: ts.CallExpression, rewrite: EvalRewrite): string | undefined {
  const text = call.arguments.length === 1 ? constantStringValue(call.arguments[0]!) : undefined;
  if (text === undefined) return undefined;
  return runOf(call, text, false, rewrite, (site) => {
    if (hasOtherMeaningInCaller(site.script.sourceFile)) return undefined;
    if (hasUseStrictPrologue(rewrite.file.statements) && !meansTheSameStrict(call, site, rewrite)) return undefined;
    return runAtScriptStart(rewrite, arrowBodyOf(site.script, true, NO_DECLARATIONS));
  });
}

/** Whether the code around the outer eval, which is not seen here, may say if the text of a direct eval is valid. */
const asksCaller = (text: string): boolean => /\bsuper\b|\btarget\b|[#\\]/.test(text);

/** What runs `text`: a throw where it is no program, and `run` of one that declares nothing in its caller. */
function runOf(
  call: ts.CallExpression,
  text: string,
  direct: boolean,
  rewrite: EvalRewrite,
  run: (site: EvalTextSite) => string | undefined,
): string | undefined {
  const own = evalTextSite(call, direct, text);
  if (own && !(direct && asksCaller(text)) && rejectsEvalSite(call, own)) return INVALID_TEXT;
  const site = own && evalTextSite(call, direct, withOwnEvals(text, rewrite, false));
  if (!site || !isValidEvalSite(site)) return undefined;
  const { varNames, blockFunctionNames } = site.names;
  return site.script.evalIsStrict || varNames.size + blockFunctionNames.size === 0 ? run(site) : undefined;
}
