// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A literal eval text written into its caller. PerformEval (§19.2.1.1) runs the text of `eval("…")` in the scopes
 * around the call, and an expression or an arrow function called at that place sees the same scopes, `this`,
 * `arguments`, `super` and `new.target`:
 *
 * - expressions only: `eval("a; b")` is `(0, a, b)`;
 * - statements: `eval("if (a) b")` is `(() => { …; return completion; })()` (`eval-completion.ts`).
 *
 * What an arrow function does not give is the caller's variable environment, in which a sloppy text declares its
 * `var`s and functions: `eval-name-places.ts` says where each of them lives instead.
 * An indirect eval runs in the global scope. Where a name of its text means another binding at the call, the text runs
 * in a function that stands at the script's start, one that `Function` makes where strict code cannot hold it
 * (`sloppy-function-call.ts`).
 */
import type { ParsedEvalScript } from "../../frontend/eval/script.js";
import { isStrictContext } from "../../shared/is-strict-function.js";
import { ts } from "../../ts-api.js";
import { completionEdits, holdsOnlyExpressions } from "./eval-completion.js";
import { type DeclarationEdits, declarationEdits } from "./eval-declaration-edits.js";
import {
  dependsOnText,
  mayRunAgain,
  type NamePlace,
  placeNames,
  statementRunningOnce,
  withGivenNames,
} from "./eval-name-places.js";
import { type EvalRewrite, heldBuiltin, runAtScriptStart } from "./eval-rewrite.js";
import { discardsValue, evalTextSite, type EvalTextSite, isValidEvalSite } from "./literal-eval-site.js";
import { givenToCaller } from "./optional-vars.js";
import { globalArgumentsStores, sloppyFunctionCall } from "./sloppy-function-call.js";
import { meansTheSameStrict } from "./strict-eval-text.js";
import { textWithOwnTemplates } from "./templates-of-run.js";
import { bindsTheSameAtCall, callerBody, hasOtherMeaningInCaller, namesLaterParameter } from "./text-at-call.js";

const NONE: ReadonlySet<string> = new Set();

/**
 * The text of an `eval`, one that its argument may turn out not to have, one that a call through a value may give the
 * realm's `eval`, or that of a further Script.
 */
export type TextKind = "eval" | "guess" | "value" | "script";

/** What runs the text of `site` in place of `call`; undefined where nothing there means the same. */
export function inlinedText(
  call: ts.CallExpression,
  given: EvalTextSite,
  rewrite: EvalRewrite,
  kind: TextKind,
): string | undefined {
  const site = siteOfRun(call, given, rewrite);
  if (!site) return undefined;
  const { script, text, direct } = site;
  const { facts, fresh, pastWith, late, ownEval, declaring } = rewrite;
  const isEval = kind !== "script";
  const isAtCall = kind === "eval" || kind === "guess";
  // Whatever gives the realm's `eval` the text may use the value.
  const used = kind === "value" || !discardsValue(call);
  if (!hasMeaningInCaller(call, site)) return undefined;
  const isSloppy = isSloppyInStrictCaller(call, site, rewrite);
  const argumentsStores = isSloppy ? globalArgumentsStores(call, site) : [];
  if (!argumentsStores) return undefined;
  const atScript = isSloppy || (!direct && !(isAtCall && bindsTheSameAtCall(call, site, rewrite)));
  if (atScript && !facts.isOnlyScript) return undefined;
  if (!atScript && namesLaterParameter(call, text)) return undefined;
  const body = direct ? callerBody(call) : undefined;
  // Global code has no optional names.
  if (!body && givenToCaller(text).size > 0) return undefined;
  const freshBefore = (body && fresh.get(body)) ?? NONE;
  const places = placeNames(call, site, freshBefore, rewrite, kind === "guess", atScript);
  const held = isEval ? undefined : (path: string) => heldBuiltin(rewrite, path);
  const declarations =
    places &&
    declarationEdits(
      script,
      places,
      !atScript && callerBody(call) ? "globalThis" : "this",
      held,
      facts.observesGlobalObject,
    );
  if (!declarations) return undefined;
  const namesAt = (wanted: NamePlace) => [...places].filter(([, place]) => place === wanted).map(([name]) => name);
  const [freshNames, lateNames, storedNames] = [namesAt("fresh"), namesAt("late"), namesAt("past-with")];
  const givesOwnEval = namesAt("own-eval").length > 0;
  if (freshNames.length + lateNames.length > 0 || givesOwnEval) {
    // The caller would have its own `eval` whichever of the texts runs.
    if (kind === "guess" && givesOwnEval) return undefined;
    declaring.add(call);
  }
  if (freshNames.length > 0) fresh.set(body!, new Set([...freshBefore, ...freshNames]));
  if (storedNames.length > 0) pastWith.set(body!, new Set([...(pastWith.get(body!) ?? []), ...storedNames]));
  if (givesOwnEval) ownEval.add(body!);
  if (lateNames.length > 0) {
    const statement = statementRunningOnce(body!.parent, call)!;
    late.set(statement, new Set([...(late.get(statement) ?? []), ...lateNames]));
  }
  if (isSloppy) {
    const edits = [...declarations.edits, ...argumentsStores];
    const body = completionEdits(script, used, { ...declarations, edits });
    return sloppyFunctionCall(call.getSourceFile(), rewrite, body);
  }
  return atScript
    ? runAtScriptStart(rewrite, arrowBodyOf(script, used, declarations))
    : withGivenNames(call, runInPlace(script, used, declarations), rewrite.optional);
}

/** `site` with the template objects of its own that each run of its text has, where there may be more than one run. */
export function siteOfRun(
  call: ts.CallExpression,
  site: EvalTextSite | undefined,
  rewrite: EvalRewrite,
): EvalTextSite | undefined {
  // A field's initializer runs for each instance.
  const runsAgain = () =>
    mayRunAgain(call, call.getSourceFile()) || ts.findAncestor(call, ts.isPropertyDeclaration) !== undefined;
  if (!site?.text.includes("`") || !runsAgain()) return site;
  return evalTextSite(call, site.direct, textWithOwnTemplates(site.text, rewrite));
}

/** The text as an expression in the scopes of its call. */
export function runInPlace(script: ParsedEvalScript, used: boolean, declarations: DeclarationEdits): string {
  const body = arrowBodyOf(script, used, declarations);
  return body.startsWith("{") ? `(() => ${body})()` : body;
}

/** The text as the body of an arrow function: an expression in parentheses, or a block. */
export function arrowBodyOf(script: ParsedEvalScript, used: boolean, declarations: DeclarationEdits): string {
  if (holdsOnlyExpressions(script) && !script.bodyIsStrict) return expressionsOf(script);
  return `{${completionEdits(script, used, declarations)}\n}`;
}

const hasMeaningInCaller = (call: ts.CallExpression, site: EvalTextSite): boolean =>
  isValidEvalSite(site) && !hasOtherMeaningInCaller(site.script.sourceFile, call);

/** Whether `site` is sloppy code whose strict caller would give it another meaning. */
const isSloppyInStrictCaller = (call: ts.CallExpression, site: EvalTextSite, rewrite: EvalRewrite): boolean =>
  !site.direct && !site.script.bodyIsStrict && isStrictContext(call) && !meansTheSameStrict(call, site, rewrite);

/** Whether the statements of `site` run as code of the caller as they do in a script of their own. */
export const meansTheSameInCaller = (call: ts.CallExpression, site: EvalTextSite, rewrite: EvalRewrite): boolean =>
  hasMeaningInCaller(call, site) && !isSloppyInStrictCaller(call, site, rewrite);

/** `(0, a, b)` for the text `a; b`. */
const expressionsOf = ({ sourceFile, statements }: ParsedEvalScript): string =>
  `(0, ${statements.map((statement) => `${(statement as ts.ExpressionStatement).expression.getText(sourceFile)}\n`).join(", ")})`;
