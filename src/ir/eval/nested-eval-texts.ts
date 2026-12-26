// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The literal evals of an eval text written into it, where they declare nothing: a direct one needs only the scopes
 * around its call, which an arrow function there has, and one by a name that holds `eval` the global scope alone.
 */
import { maskFunctionLabels } from "../../shared/function-labels.js";
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { applyEdits, ownTextMark, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { declarationEdits } from "./eval-declaration-edits.js";
import { placesInFunction, withGivenNames } from "./eval-name-places.js";
import { type EvalRewrite, runAtScriptStart } from "./eval-rewrite.js";
import { mayCallHeldEval, namesHoldingEval } from "./eval-value-calls.js";
import { callReplacement, guardedEvalCall } from "./guarded-eval-call.js";
import { arrowBodyOf, runInPlace, siteOfRun } from "./inlined-text.js";
import { INVALID_TEXT } from "./invalid-text.js";
import {
  evalTextSite,
  type EvalTextSite,
  isValidEvalSite,
  literalEvalSite,
  rejectsEvalSite,
} from "./literal-eval-site.js";
import { mayHaveOctalLiteral, respelledOctal } from "./octal-literals.js";
import { meansTheSameStrict } from "./strict-eval-text.js";
import { givenToCaller, type OptionalVars } from "./optional-vars.js";
import { hasOtherMeaningInCaller } from "./text-at-call.js";

/** The rewrite of a text; `caller` is the direct eval that has it, if that is known. */
export type TextRewrite = EvalRewrite & { readonly caller?: ts.CallExpression };

const STRICT = '"use strict";';

/**
 * The text with those evals written, each a call that asks what `eval` holds where code may replace it, and with the
 * literals of sloppy code alone in the spelling that all code has. A function that holds one answers the text it had
 * (`ownTextMark`); one that has no place for it keeps its evals. The one declaration of a text that is a `"function"` gets
 * its mark from the caller, and a `"strict"` text runs in strict code. Any other loses the labels of its functions. The
 * text's own scope is the one of `rewrite.caller`.
 */
export function withOwnEvals(labelled: string, rewrite: TextRewrite, kind?: "function" | "strict"): string {
  const text = kind === undefined ? maskFunctionLabels(labelled, true) : labelled;
  if (!text.includes("eval") && !mayHaveOctalLiteral(text)) return text;
  const head = kind === "strict" ? STRICT : "";
  const file = ts.createSourceFile("text.js", head + text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const holders = rewrite.facts.isOnlyScript ? namesHoldingEval(file) : new Set<string>();
  const optional = rewrite.optional?.ofText();
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    const before = edits.length;
    const answersText =
      (ts.isFunctionLike(node) || ts.isClassLike(node)) && !(kind === "function" && node === file.statements[0]);
    const mark = answersText ? ownTextMark(node) : undefined;
    if (answersText && !mark) return;
    const written = ts.isCallExpression(node) ? writtenEval(node, holders, rewrite, optional) : undefined;
    const literal = respelledOctal(node);
    if (written !== undefined) edits.push(callReplacement(node as ts.CallExpression, written));
    else if (literal !== undefined) edits.push({ pos: node.getStart(), end: node.end, text: literal });
    else ts.forEachChild(node, visit);
    if (mark && edits.length > before) edits.push(mark);
  };
  visit(file);
  if (optional) edits.push(...optional.declarations());
  return applyEdits(head + text, edits).slice(head.length);
}

/**
 * The text of the direct eval that is all `file`, a valid text of a direct eval, holds: `eval("…")`. It has the scopes
 * of that text, in which it declares the same names, and its value is that text's.
 */
export function onlyEvalText({ statements }: ts.SourceFile): string | undefined {
  const [statement] = statements;
  if (statements.length !== 1 || !ts.isExpressionStatement(statement!) || !ts.isCallExpression(statement.expression))
    return undefined;
  const site = literalEvalSite(statement.expression);
  return site?.direct ? site.text : undefined;
}

function writtenEval(
  call: ts.CallExpression,
  holders: ReadonlySet<string>,
  rewrite: TextRewrite,
  optional: OptionalVars | undefined,
): string | undefined {
  const direct = directRun(call, rewrite, optional);
  if (direct !== undefined) return rewrite.facts.mayReplaceEval ? guardedEvalCall(call, direct, false) : direct;
  // A direct eval of a text without a run here has the scopes of its call.
  const held = !isDirectEvalCall(call) && mayCallHeldEval(call, holders) ? heldRun(call, rewrite) : undefined;
  return held === undefined ? undefined : guardedEvalCall(call, held, false);
}

const NO_DECLARATIONS = { hoisted: [], edits: [] };

/** The run of a literal text of a direct eval: its scopes are those of the call. */
function directRun(
  call: ts.CallExpression,
  rewrite: TextRewrite,
  optional: OptionalVars | undefined,
): string | undefined {
  const literal = literalEvalSite(call);
  if (!literal?.direct) return undefined;
  return runOf(call, literal.text, true, rewrite, (site) => {
    const places = declaresNames(site) ? optional && placesInFunction(call, site, optional) : new Map();
    const declarations = places && declarationEdits(site.script, places, "globalThis");
    const written = declarations && runInPlace(site.script, true, declarations);
    return written && withGivenNames(call, written, optional);
  });
}

/** Whether a text declares something in its caller's variable environment. */
const declaresNames = ({ script, names }: EvalTextSite): boolean =>
  !script.evalIsStrict && names.varNames.size + names.blockFunctionNames.size > 0;

/** Whether code of the text itself says what `call` may name: a class, or a function that is no arrow function. */
const hasOwnScope = (call: ts.CallExpression): boolean =>
  ts.findAncestor(call, (node) => ts.isClassLike(node) || (ts.isFunctionLike(node) && !ts.isArrowFunction(node))) !==
  undefined;

/** The run of a literal text by a held `eval`: a function of the script, which may be strict where the text is not. */
function heldRun(call: ts.CallExpression, rewrite: TextRewrite): string | undefined {
  const text = call.arguments.length === 1 ? constantStringValue(call.arguments[0]!) : undefined;
  if (text === undefined) return undefined;
  return runOf(call, text, false, rewrite, (site) => {
    if (declaresNames(site) || givenToCaller(site.text).size > 0 || hasOtherMeaningInCaller(site.script.sourceFile))
      return undefined;
    if (hasUseStrictPrologue(rewrite.file.statements) && !meansTheSameStrict(call, site, rewrite)) return undefined;
    return runAtScriptStart(rewrite, arrowBodyOf(site.script, true, NO_DECLARATIONS));
  });
}

/** Whether the code around the outer eval, which is not seen here, may say if the text of a direct eval is valid. */
const asksCaller = (text: string): boolean => /\bsuper\b|\btarget\b|[#\\]/.test(text);

/** What runs `text`: a throw where it is no program, and the `run` of any other. */
function runOf(
  call: ts.CallExpression,
  text: string,
  direct: boolean,
  rewrite: TextRewrite,
  run: (site: EvalTextSite) => string | undefined,
): string | undefined {
  // The outer eval's call says what the text may name where only arrow functions stand between.
  const caller = direct && !hasOwnScope(call) ? rewrite.caller : undefined;
  const around = caller ?? call;
  const own = evalTextSite(call, direct, text, around);
  if (!own) return undefined;
  if (!(direct && !caller && asksCaller(text)) && rejectsEvalSite(around, own)) return INVALID_TEXT;
  const kind = own.script.evalIsStrict ? "strict" : undefined;
  const inner = { ...rewrite, caller: direct ? around : undefined };
  const written = evalTextSite(call, direct, withOwnEvals(text, inner, kind), around);
  const site = siteOfRun(call, written, inner, around);
  return site && isValidEvalSite(site) ? run(site) : undefined;
}
