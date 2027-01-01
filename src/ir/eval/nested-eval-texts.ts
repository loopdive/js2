// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The literal evals of an eval text written into it, where they declare nothing: a direct one needs only the scopes
 * around its call, which an arrow function there has, and one by a name that holds `eval` the global scope alone. The
 * calls of `Function` in a text are here too, as the bodies of their functions hold evals again.
 */
import { callerOfText, placeTextAt } from "../../shared/eval-text-callers.js";
import { maskFunctionLabels } from "../../shared/function-labels.js";
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { constantStringValue, constantTexts } from "../../shared/literal-string-value.js";
import { applyEdits, ownTextMark, textMark, type TextEdit } from "../../shared/written-over-source.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { withCallerFrames } from "../functions/caller-frame-text.js";
import { declarationEdits } from "./eval-declaration-edits.js";
import { placesInFunction, withGivenNames } from "./eval-name-places.js";
import { type EvalRewrite, runAtScriptStart } from "./eval-rewrite.js";
import { mayCallHeldEval, namesHoldingEval } from "./eval-value-calls.js";
import { sourceTextOfTexts } from "./function-kinds.js";
import { functionLeavingItsScope, rejectsFunctionTexts } from "./function-site-texts.js";
import { callReplacement, guardedEvalCall } from "./guarded-eval-call.js";
import { arrowBodyOf, runInPlace, siteOfRun } from "./inlined-text.js";
import { INVALID_TEXT, thrownSyntaxError } from "./invalid-text.js";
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
import { codeMayRebind } from "./run-texts.js";
import { parsedText } from "./templates-of-run.js";
import { hidesGlobal } from "./sloppy-function-call.js";
import { hasOtherMeaningInCaller, holdsDirectEval } from "./text-at-call.js";

const STRICT = '"use strict";';

/**
 * The text with those evals written, each a call that asks what `eval` holds where code may replace it, with its calls of
 * `Function` that need another form (`writtenFunction`), and with the literals of sloppy code alone in the spelling that
 * all code has. A function that holds one answers the text it had (`ownTextMark`); one that has no place for it keeps its
 * evals. The one declaration of a text that is a `"function"` gets its mark from the caller, and a `"strict"` text runs in
 * strict code. Any other loses the labels of its functions. `caller`: the direct eval of the text.
 */
export function withOwnEvals(
  labelled: string,
  rewrite: EvalRewrite,
  kind?: "function" | "strict",
  caller?: ts.CallExpression,
): string {
  const text = kind === undefined ? maskFunctionLabels(labelled, true) : labelled;
  if (!/eval|Function/.test(text) && !mayHaveOctalLiteral(text)) return text;
  const head = kind === "strict" ? STRICT : "";
  const file = ts.createSourceFile("text.js", head + text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (caller) placeTextAt(file, caller);
  const holders = rewrite.facts.isOnlyScript ? namesHoldingEval(file) : new Set<string>();
  const optional = rewrite.optional?.ofText();
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    const before = edits.length;
    const answersText =
      (ts.isFunctionLike(node) || ts.isClassLike(node)) && !(kind === "function" && node === file.statements[0]);
    const mark = answersText ? ownTextMark(node) : undefined;
    if (answersText && !mark) return;
    const written = ts.isCallExpression(node)
      ? (writtenEval(node, holders, rewrite, optional) ?? writtenFunction(node, rewrite))
      : undefined;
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
  rewrite: EvalRewrite,
  optional: OptionalVars | undefined,
): string | undefined {
  // The script's own `eval` runs no text, and nothing gives the program the realm's from its start.
  if (hidesGlobal(rewrite.file, "eval")) return undefined;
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
  rewrite: EvalRewrite,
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

/** The run of a literal text by a held `eval`: a function of the script, which may be strict where the text is not. */
function heldRun(call: ts.CallExpression, rewrite: EvalRewrite): string | undefined {
  const text = call.arguments.length === 1 ? constantStringValue(call.arguments[0]!) : undefined;
  if (text === undefined) return undefined;
  return runOf(call, text, false, rewrite, (site) => {
    if (declaresNames(site) || givenToCaller(site.text).size > 0 || hasOtherMeaningInCaller(site.script.sourceFile))
      return undefined;
    if (hasUseStrictPrologue(rewrite.file.statements) && !meansTheSameStrict(call, site, rewrite)) return undefined;
    return runAtScriptStart(rewrite, arrowBodyOf(site.script, true, NO_DECLARATIONS));
  });
}

/** What runs `text`: a throw where it is no program, and the `run` of any other. */
function runOf(
  call: ts.CallExpression,
  text: string,
  direct: boolean,
  rewrite: EvalRewrite,
  run: (site: EvalTextSite) => string | undefined,
): string | undefined {
  const own = evalTextSite(call, direct, text);
  if (!own) return undefined;
  if (rejectsEvalSite(call, own)) return INVALID_TEXT;
  const strictness = own.script.evalIsStrict ? "strict" : undefined;
  const written = withOwnEvals(text, rewrite, strictness, direct ? call : undefined);
  const site = siteOfRun(call, evalTextSite(call, direct, written), rewrite);
  return site && isValidEvalSite(site) ? run(site) : undefined;
}

/** The call of `Function` with constant arguments, whose function is a script of its own. */
export const callOfFunction = (texts: readonly string[]): string =>
  `Function(${texts.map((text) => JSON.stringify(text)).join(", ")})`;

/**
 * `texts` with the body written: the callers of its functions, its evals and then what `further` does. Undefined where
 * that changes nothing, where an eval has no lowering and where the parameters hold one.
 */
export function textsWithOwnEvals(
  declaration: ts.FunctionDeclaration,
  texts: readonly string[],
  rewrite: EvalRewrite,
  further = (body: string): string => body,
): readonly string[] | undefined {
  const text = declaration.getText();
  const code = withOwnEvals(withCallerFrames(text), rewrite, "function");
  const head = text.slice(0, declaration.body!.getStart() - declaration.getStart() + "{\n".length);
  if (!code.startsWith(head) || hasDirectEval(code)) return undefined;
  const body = further(code.slice(head.length, -2));
  if (body === text.slice(head.length, -2)) return undefined;
  return [...texts.slice(0, -1), textMark(sourceTextOfTexts(texts, "function")) + body];
}

export const hasDirectEval = (text: string): boolean => holdsDirectEval(parsedText(text));

/**
 * `Function(…)` of constant texts: the error that they throw, or the same call with the spelling of their literals that a
 * script of the program can have. Undefined for a call that needs neither.
 */
function writtenFunction(call: ts.CallExpression, rewrite: EvalRewrite): string | undefined {
  const { expression: callee, questionDotToken } = call;
  if (!ts.isIdentifier(callee) || callee.text !== "Function" || questionDotToken) return undefined;
  const texts = constantTexts(call.arguments);
  if (!texts || runsInWith(call)) return undefined;
  if ([rewrite.file, call.getSourceFile()].some((file) => codeMayRebind(file, "Function"))) return undefined;
  if (rewrite.facts.isOnlyScript && rejectsFunctionTexts(texts, "function", rewrite.facts.isValidScript))
    return thrownSyntaxError(rewrite);
  const declaration = texts.some(mayHaveOctalLiteral) ? functionLeavingItsScope(texts) : undefined;
  const written = declaration && textsWithOwnEvals(declaration, texts, rewrite);
  return written && callOfFunction(written);
}

/** Whether an object of a `with` may hold a name at `call`, or at a direct eval around its text. */
function runsInWith(call: ts.CallExpression): boolean {
  const caller = callerOfText(call.getSourceFile());
  return isInWithBody(call, true) || (caller !== undefined && runsInWith(caller));
}
