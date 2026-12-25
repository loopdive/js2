// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The calls of `eval` and `Function` in a file whose texts are known, or may be guessed, with those texts written into
 * the file: `inlined-text.ts` says how a text runs in place of its call, `function-at-script-start.ts` where a function
 * stands that a text makes.
 */
import { globalEvalCallee } from "../../eval-call-shape.js";
import { constantStringValue, constantTexts } from "../../shared/literal-string-value.js";
import { isStringStatement } from "../../shared/use-strict-directive.js";
import { insertion, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { convertedFunctionCall } from "./converted-function-call.js";
import { type EvalRewrite, type InlineEvalFacts, newRewrite } from "./eval-rewrite.js";
import { functionThroughCall, mayCallHeldEval, namesHoldingEval } from "./eval-value-calls.js";
import { functionOfTexts } from "./function-at-script-start.js";
import { furtherScript } from "./further-script.js";
import { guessedTexts } from "./guessed-texts.js";
import { asksForBuiltInEval, BUILT_IN_EVAL_CAPTURE, callReplacement, guardedEvalCall } from "./guarded-eval-call.js";
import { inlinedText, type TextKind } from "./inlined-text.js";
import {
  bindsNameAt,
  calleeIsUnshadowedGlobal,
  evalTextSite,
  INVALID_TEXT,
  rejectsEvalSite,
} from "./literal-eval-site.js";
import { withOwnEvals } from "./nested-eval-texts.js";
import { partlyKnownRun } from "./partly-known-text.js";
import { heldText, suspendsCaller } from "./text-at-call.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** The edits that write every literal eval of `file` that can run in its caller there. */
export function inlinedEvalEdits(file: ts.SourceFile, facts: InlineEvalFacts): readonly TextEdit[] {
  const edits: TextEdit[] = [];
  // The names the rewrite makes are no names of the program.
  if (!/eval|Function/.test(file.text) || file.text.includes(WRITTEN_NAME_PREFIX)) return edits;
  const holders = facts.isOnlyScript ? namesHoldingEval(file) : new Set<string>();
  const rewrite = newRewrite(facts);
  const visit = (node: ts.Node): void => {
    const text = ts.isCallExpression(node) || ts.isNewExpression(node) ? writtenCall(node) : undefined;
    if (text === undefined) ts.forEachChild(node, visit);
    else edits.push(callReplacement(node as ts.CallExpression | ts.NewExpression, text));
  };
  const writtenCall = (call: ts.CallExpression | ts.NewExpression): string | undefined => {
    if (call.arguments?.some(suspendsCaller)) return undefined;
    if (ts.isNewExpression(call)) return madeFunction(call);
    if (facts.isOnlyScript && facts.runsScript(call)) return furtherScript(call, rewrite);
    const isHeld = mayCallHeldEval(call, holders);
    const inlined = inlinedCall(call, isHeld, rewrite);
    if (inlined !== undefined && (isHeld || facts.mayReplaceEval))
      return guardedEvalCall(call, inlined, rewrite.declaring.has(call));
    return inlined ?? functionThroughCall(call, facts.isBuiltin, make) ?? madeFunction(call);
  };
  const make = (texts: readonly string[]) => functionOfTexts(texts, file, rewrite);
  const madeFunction = (call: ts.CallExpression | ts.NewExpression) =>
    facts.isOnlyScript ? convertedFunctionCall(call, facts.isBuiltin, make) : undefined;
  visit(file);
  const first = file.statements.find((statement) => !isStringStatement(statement));
  const made = [...edits.map(({ text }) => text), ...rewrite.atScript];
  const start = (made.some(asksForBuiltInEval) ? BUILT_IN_EVAL_CAPTURE : "") + rewrite.atScript.join("");
  if (start) edits.unshift(insertion(first?.getStart(file) ?? file.end, start));
  // Each function's fresh `var`s stand at the end of its body: nothing reads them before their eval.
  for (const [body, names] of rewrite.fresh) edits.push(insertion(body.end - 1, `\nvar ${[...names].join(", ")};`));
  for (const [{ pos }, names] of rewrite.late) edits.push(insertion(pos, `\nlet ${names.join(", ")};`));
  return edits;
}

/** The expression in place of `call`, one of the global `eval` or of a value that may be it (`isHeld`). */
function inlinedCall(call: ts.CallExpression, isHeld: boolean, rewrite: EvalRewrite): string | undefined {
  const { facts } = rewrite;
  const callee = globalEvalCallee(call);
  if (!isHeld && !(callee && calleeIsUnshadowedGlobal(call, "eval", callee.evalIdentifier))) return undefined;
  if (callee && !facts.isBuiltin(callee.evalIdentifier)) return undefined;
  // What the held eval is written as names `eval` itself.
  if (isHeld && bindsNameAt(call, "eval")) return undefined;
  const [source, ...ignored] = call.arguments;
  if (!constantTexts(ignored)) return undefined;
  if (!source) return "void 0";
  const run = (constant: string, kind: TextKind): string | undefined => {
    const text = withOwnEvals(constant, facts.mayReplaceEval, false);
    const site = evalTextSite(call, callee?.direct === true, text);
    if (site && isHeld && rejectsEvalSite(call, site)) return INVALID_TEXT;
    return site && inlinedText(call, site, rewrite, kind);
  };
  const held = constantStringValue(source, (name) => heldText(name, call));
  if (held !== undefined) return run(held, "eval");
  const partly = partlyKnownRun(source, (text) => run(text, "guess"), asEvalValue);
  if (partly !== undefined) return partly;
  const [guess] = guessedTexts([source], call) ?? [];
  const expected = guess === undefined ? undefined : run(guess, "guess");
  return checkedArgument(source, expected === undefined ? undefined : { text: guess!, run: expected });
}

const VALUE = `${WRITTEN_NAME_PREFIX}value`;

/** The value of `source` where it is no string (§19.2.1.1 step 2); a string runs as `expected` or goes to `eval` as a value. */
const checkedArgument = (source: ts.Expression, expected: { text: string; run: string } | undefined): string =>
  `((${VALUE}) => ${expected ? `${VALUE} === ${JSON.stringify(expected.text)} ? ${expected.run} : ` : ""}` +
  `typeof ${VALUE} === "string" ? ${asEvalValue(VALUE)} : ${VALUE})(${source.getText()})`;

/** The call of `eval` as a value with `text`, which aborts at any string (`guardedEvalCall`). */
const asEvalValue = (text: string): string => `((${VALUE}_eval) => ${VALUE}_eval(${text}))(eval)`;
