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
import { declarationEdits } from "./eval-declaration-edits.js";
import { placeNames } from "./eval-name-places.js";
import { type EvalRewrite, type InlineEvalFacts, heldBuiltin, runAtScriptStart } from "./eval-rewrite.js";
import { discardsValue, type EvalTextSite, isValidEvalSite } from "./literal-eval-site.js";
import { globalArgumentsStores, sloppyFunctionCall } from "./sloppy-function-call.js";
import { meansTheSameStrict } from "./strict-eval-text.js";
import { bindsTheSameAtCall, callerBody, hasOtherMeaningInCaller, namesLaterParameter } from "./text-at-call.js";

const NONE: ReadonlySet<string> = new Set();

/** The text of an `eval`, one that its argument may turn out not to have, or that of a further Script. */
export type TextKind = "eval" | "guess" | "script";

/** What runs the text of `site` in place of `call`; undefined where nothing there means the same. */
export function inlinedText(
  call: ts.CallExpression,
  site: EvalTextSite,
  rewrite: EvalRewrite,
  kind: TextKind,
): string | undefined {
  const { script, text, direct } = site;
  const { facts, fresh, declaring } = rewrite;
  const isEval = kind !== "script";
  if (!hasMeaningInCaller(site)) return undefined;
  const isSloppy = isSloppyInStrictCaller(call, site, facts);
  const argumentsStores = isSloppy ? globalArgumentsStores(call, site) : [];
  if (!argumentsStores || (isSloppy && !isEval)) return undefined;
  const atScript = isSloppy || (!direct && !(isEval && bindsTheSameAtCall(call, site, fresh)));
  if (atScript && !facts.isOnlyScript) return undefined;
  if (!atScript && namesLaterParameter(call, text)) return undefined;
  const body = direct ? callerBody(call) : undefined;
  const freshBefore = (body && fresh.get(body)) ?? NONE;
  const places = placeNames(call, site, freshBefore, facts.observesGlobalObject, atScript);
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
  const freshNames = [...places].filter(([, place]) => place === "fresh").map(([name]) => name);
  // The caller has its `var`s whatever the guess is worth.
  if (freshNames.length > 0 && kind === "guess") return undefined;
  if (freshNames.length > 0) {
    fresh.set(body!, new Set([...freshBefore, ...freshNames]));
    declaring.add(call);
  }
  if (isSloppy) {
    const edits = [...declarations.edits, ...argumentsStores];
    const body = completionEdits(script, !discardsValue(call), { ...declarations, edits });
    return sloppyFunctionCall(call.getSourceFile(), rewrite, body);
  }
  const expressions = holdsOnlyExpressions(script) && !script.bodyIsStrict ? expressionsOf(script) : undefined;
  const run = expressions ?? `{${completionEdits(script, !discardsValue(call), declarations)}\n}`;
  if (!atScript) return expressions ?? `(() => ${run})()`;
  return runAtScriptStart(rewrite, run);
}

const hasMeaningInCaller = (site: EvalTextSite): boolean =>
  isValidEvalSite(site) && !hasOtherMeaningInCaller(site.script.sourceFile);

/** Whether `site` is sloppy code whose strict caller would give it another meaning. */
const isSloppyInStrictCaller = (
  call: ts.CallExpression,
  site: EvalTextSite,
  { observesGlobalObject }: InlineEvalFacts,
): boolean =>
  !site.direct &&
  !site.script.bodyIsStrict &&
  isStrictContext(call) &&
  !meansTheSameStrict(call, site, observesGlobalObject);

/** Whether the statements of `site` run as code of the caller as they do in a script of their own. */
export const meansTheSameInCaller = (call: ts.CallExpression, site: EvalTextSite, facts: InlineEvalFacts): boolean =>
  hasMeaningInCaller(site) && !isSloppyInStrictCaller(call, site, facts);

/** `(0, a, b)` for the text `a; b`. */
const expressionsOf = ({ sourceFile, statements }: ParsedEvalScript): string =>
  `(0, ${statements.map((statement) => `${(statement as ts.ExpressionStatement).expression.getText(sourceFile)}\n`).join(", ")})`;
