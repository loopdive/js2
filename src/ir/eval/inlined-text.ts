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
 * in a function that stands at the script's start.
 */
import type { ParsedEvalScript } from "../../frontend/eval/script.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { containsArguments } from "../../shared/identifier-positions.js";
import { isStrictContext } from "../../shared/is-strict-function.js";
import { ts } from "../../ts-api.js";
import { completionEdits, holdsOnlyExpressions } from "./eval-completion.js";
import { declarationEdits } from "./eval-declaration-edits.js";
import { placeNames } from "./eval-name-places.js";
import { type EvalRewrite, runAtScriptStart } from "./eval-rewrite.js";
import { discardsValue, type EvalTextSite, isValidEvalSite } from "./literal-eval-site.js";
import { meansTheSameStrict } from "./strict-eval-text.js";
import {
  bindsTheSameAtCall,
  callerBody,
  hasOtherMeaningInCaller,
  namesLaterParameter,
  runsInFunction,
} from "./text-at-call.js";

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
  if (!isValidEvalSite(site) || hasOtherMeaningInCaller(script.sourceFile)) return undefined;
  if (
    !direct &&
    !script.bodyIsStrict &&
    isStrictContext(call) &&
    !meansTheSameStrict(call, site, facts.observesGlobalObject)
  )
    return undefined;
  const atScript = !direct && !(isEval && bindsTheSameAtCall(call, site, fresh));
  if (atScript && !(facts.isOnlyScript && bindsArguments(call, script))) return undefined;
  if (!atScript && namesLaterParameter(call, text)) return undefined;
  const body = direct ? callerBody(call) : undefined;
  const freshBefore = (body && fresh.get(body)) ?? NONE;
  const places = placeNames(call, site, freshBefore, facts.observesGlobalObject, atScript);
  const declarations =
    places && declarationEdits(script, places, !atScript && runsInFunction(call) ? "globalThis" : "this", isEval);
  if (!declarations) return undefined;
  const freshNames = [...places].filter(([, place]) => place === "fresh").map(([name]) => name);
  // The caller has its `var`s whatever the guess is worth.
  if (freshNames.length > 0 && kind === "guess") return undefined;
  if (freshNames.length > 0) {
    fresh.set(body!, new Set([...freshBefore, ...freshNames]));
    declaring.add(call);
  }
  const expressions = holdsOnlyExpressions(script) && !script.bodyIsStrict ? expressionsOf(script) : undefined;
  const run = expressions ?? `{${completionEdits(script, !discardsValue(call), declarations)}\n}`;
  if (!atScript) return expressions ?? `(() => ${run})()`;
  return runAtScriptStart(rewrite, run);
}

/** Whether the script of `call` declares the `arguments` that `script` reads, if it does: an arrow function lowers no other. */
const bindsArguments = (call: ts.Node, script: ParsedEvalScript): boolean =>
  !containsArguments(script.sourceFile) || scriptGlobalDeclarations(call.getSourceFile()).names.includes("arguments");

/** `(0, a, b)` for the text `a; b`. */
const expressionsOf = ({ sourceFile, statements }: ParsedEvalScript): string =>
  `(0, ${statements.map((statement) => `${(statement as ts.ExpressionStatement).expression.getText(sourceFile)}\n`).join(", ")})`;
