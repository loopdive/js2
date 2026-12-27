// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The texts that reach `eval` and the constructors of functions through a value: `object.run(text)`,
 * `eval.apply(null, [text])`, `[text].map(eval)`. No code can stand in place of such a call. The realm's own function
 * asks one of the program for the code (`realm/realm-code-text.ts`), which has it for the texts a trial run saw.
 */
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { ts } from "../../ts-api.js";
import { arm, holdsTaggedTemplate, realmCodeFunction } from "../realm/realm-code-text.js";
import { makesRealms } from "../realm/realm-entry.js";
import { FUNCTION_HEADS, type FunctionKind } from "../realm/realm-texts.js";
import { REALM_CODE_ARGUMENTS } from "../program/dynamic-realm-code.js";
import type { EvalRewrite } from "./eval-rewrite.js";
import { functionOfGuess, functionOfKeyword } from "./function-at-script-start.js";
import { type FunctionKeyword, sourceTextOfTexts } from "./function-kinds.js";
import { rejectsFunctionTexts } from "./function-site-texts.js";
import { thrownSyntaxError } from "./invalid-text.js";
import { type ReachedRun, reachedInFile } from "./reached-texts.js";

type RunText = (site: ts.CallExpression, text: string) => string | undefined;

const KINDS = new Map(Object.entries(FUNCTION_HEADS).map(([kind, head]) => [head, kind as FunctionKind]));

/** The calls of a file with code for the texts that they give `eval`, and those with code for a constructor's. */
interface WrittenCalls {
  readonly evals: ReadonlySet<ts.Node>;
  readonly constructors: ReadonlySet<ts.Node>;
}

/** The function of the texts; empty where there are none. `runText`: what runs a text of `eval` in the global scope. */
export function codeOfValueTexts(rewrite: EvalRewrite, written: WrittenCalls, runText: RunText): string {
  const { file, facts } = rewrite;
  // Another realm than the script's may get the text (`withRealmCode`).
  if (!facts.isOnlyScript || makesRealms([file])) return "";
  // The realm's function would run the text of a direct eval without the scopes of the call.
  const keepsDirectEval = (node: ts.Node): boolean =>
    (isDirectEvalCall(node) && !written.evals.has(node)) || ts.forEachChild(node, keepsDirectEval) === true;
  if (keepsDirectEval(file)) return "";
  const arms = new Set<string>();
  for (const [site, { runs }] of reachedInFile(file)) {
    for (const run of runs) {
      if (!run.isInner && (run.keyword ? written.constructors : written.evals).has(site)) continue;
      const code = armOf(run, site, rewrite, runText);
      if (code !== undefined) arms.add(code);
    }
  }
  return arms.size === 0 ? "" : realmCodeFunction([...arms]);
}

function armOf(
  { keyword, texts }: ReachedRun,
  site: ts.Node,
  rewrite: EvalRewrite,
  runText: RunText,
): string | undefined {
  // No text of `eval` comes from what a `new` calls.
  const ofEval = () => (ts.isCallExpression(site) ? runText(site, texts[0]!) : undefined);
  const code = keyword ? functionOf(keyword, texts, rewrite) : ofEval();
  if (code === undefined || texts.length > REALM_CODE_ARGUMENTS.length) return undefined;
  const source = keyword ? sourceTextOfTexts(texts, keyword) : texts[0]!;
  const parsed = ts.createSourceFile("text.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return arm(keyword ? KINDS.get(keyword)! : "%eval%", texts, `return ${code};`, holdsTaggedTemplate(parsed));
}

function functionOf(keyword: FunctionKeyword, texts: readonly string[], rewrite: EvalRewrite): string | undefined {
  if (rejectsFunctionTexts(texts, keyword, rewrite.facts.isValidScript)) return thrownSyntaxError(rewrite);
  if (keyword === "function") return functionOfGuess(texts, rewrite);
  const made = functionOfKeyword(keyword, texts, rewrite);
  return made === "error" ? thrownSyntaxError(rewrite) : made;
}
