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
import { calleeIsUnshadowedGlobal, evalTextSite, isValidEvalSite, rejectsEvalSite } from "./literal-eval-site.js";
import { withOwnEvals } from "./nested-eval-texts.js";
import {
  declaringRun,
  type ParameterVars,
  parameterVarEdits,
  parameterVars,
  textWithOwnNames,
} from "./parameter-eval-vars.js";
import { heldText, suspendsCaller } from "./text-at-call.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** The edits that write every literal eval of `file` that can run in its caller there. */
export function inlinedEvalEdits(file: ts.SourceFile, facts: InlineEvalFacts): readonly TextEdit[] {
  const edits: TextEdit[] = [];
  // The names the rewrite makes are no names of the program.
  if (!/eval|Function/.test(file.text) || file.text.includes(WRITTEN_NAME_PREFIX)) return edits;
  const holders = facts.isOnlyScript ? namesHoldingEval(file) : new Set<string>();
  const rewrite = newRewrite(facts, holders);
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
  edits.push(...parameterVarEdits(rewrite.inParameters));
  return edits;
}

/** The expression in place of `call`, one of the global `eval` or of a value that may be it (`isHeld`). */
function inlinedCall(call: ts.CallExpression, isHeld: boolean, rewrite: EvalRewrite): string | undefined {
  const { facts } = rewrite;
  const callee = globalEvalCallee(call);
  if (!isHeld && !(callee && calleeIsUnshadowedGlobal(call, "eval", callee.evalIdentifier))) return undefined;
  if (callee && !facts.isBuiltin(callee.evalIdentifier)) return undefined;
  const [source, ...ignored] = call.arguments;
  if (!source) return callee && "void 0";
  const run = (constant: string, kind: TextKind): string | undefined => {
    const text = withOwnEvals(constant, facts.mayReplaceEval, false);
    const site = evalTextSite(call, callee?.direct === true, text);
    if (site && isHeld && rejectsEvalSite(call, site)) return `(0, eval)(${JSON.stringify(text)})`;
    const vars = site && kind === "eval" && isValidEvalSite(site) ? parameterVars(call, site, rewrite) : undefined;
    return vars
      ? runInParameters(call, textWithOwnNames(site!, vars), vars, rewrite)
      : site && inlinedText(call, site, rewrite, kind);
  };
  const isAlone = !ts.isSpreadElement(source) && constantTexts(ignored) !== undefined;
  const held = isAlone ? constantStringValue(source, (name) => heldText(name, call)) : undefined;
  if (held !== undefined) return run(held, "eval");
  const guess = isAlone
    ? guessedTexts([source], call)?.[0]
    : call.arguments.map((argument) => constantStringValue(argument)).find((text) => text !== undefined);
  const expected = guess === undefined ? undefined : run(guess, "guess");
  const value = isAlone ? source.getText() : `[${call.arguments.map((argument) => argument.getText()).join(", ")}][0]`;
  return checkedArgument(value, expected === undefined ? undefined : { text: guess!, run: expected });
}

/** `text`, whose `var`s have the names that `vars` gives the parameters around the call. */
function runInParameters(
  call: ts.CallExpression,
  text: string,
  vars: ParameterVars,
  rewrite: EvalRewrite,
): string | undefined {
  const site = evalTextSite(call, true, text);
  const run = site && inlinedText(call, site, rewrite, "eval");
  if (run === undefined) return undefined;
  rewrite.inParameters.push(vars);
  return declaringRun(run, vars);
}

const VALUE = `${WRITTEN_NAME_PREFIX}value`;

/** The value of `source` where it is no string (§19.2.1.1 step 2); a string runs as `expected` or goes to `eval` as a value. */
const checkedArgument = (source: string, expected: { text: string; run: string } | undefined): string =>
  `((${VALUE}) => ${expected ? `${VALUE} === ${JSON.stringify(expected.text)} ? ${expected.run} : ` : ""}` +
  `typeof ${VALUE} === "string" ? ((${VALUE}_eval) => ${VALUE}_eval(${VALUE}))(eval) : ${VALUE})(${source})`;
