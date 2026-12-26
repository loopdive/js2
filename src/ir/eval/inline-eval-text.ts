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
import { callMadeAtScriptStart, type EvalRewrite, type InlineEvalFacts, newRewrite } from "./eval-rewrite.js";
import { functionThroughCall, mayCallHeldEval, namesHoldingEval } from "./eval-value-calls.js";
import { functionConstructorCall } from "./function-constructor-calls.js";
import { functionSubclassEdits } from "./function-subclasses.js";
import { functionOfTexts } from "./function-at-script-start.js";
import { furtherScript } from "./further-script.js";
import { fitsProgram, whereExpected } from "./expected-texts.js";
import { guessedTexts } from "./guessed-texts.js";
import { asksForBuiltInEval, BUILT_IN_EVAL_CAPTURE, callReplacement, guardedEvalCall } from "./guarded-eval-call.js";
import { INVALID_TEXT, thrownSyntaxError } from "./invalid-text.js";
import { inlinedText, type TextKind } from "./inlined-text.js";
import {
  bindsNameAt,
  calleeIsUnshadowedGlobal,
  evalTextSite,
  isValidEvalSite,
  rejectsEvalSite,
  rejectsScript,
} from "./literal-eval-site.js";
import { withOwnEvals } from "./nested-eval-texts.js";
import { withoutOctalLiterals } from "./octal-literals.js";
import {
  declaringRun,
  type ParameterVars,
  parameterVarEdits,
  parameterVars,
  textWithOwnNames,
} from "./parameter-eval-vars.js";
import { partlyKnownRun } from "./partly-known-text.js";
import { heldText, suspendsCaller } from "./text-at-call.js";
import { WRITTEN_NAME_PREFIX, WRITTEN_VALUE } from "./written-names.js";

/** The edits that write every literal eval of `file` that can run in its caller there. */
export function inlinedEvalEdits(file: ts.SourceFile, facts: InlineEvalFacts): readonly TextEdit[] {
  const edits: TextEdit[] = [];
  // The names the rewrite makes are no names of the program.
  if (!/eval|Function|\.constructor\b/.test(file.text) || file.text.includes(WRITTEN_NAME_PREFIX)) return edits;
  const holders = facts.isOnlyScript ? namesHoldingEval(file) : new Set<string>();
  const rewrite = newRewrite(file, facts, holders);
  const visit = (node: ts.Node): void => {
    if (facts.isOnlyScript && ts.isClassLike(node)) edits.push(...functionSubclassEdits(node, rewrite));
    const text = ts.isCallExpression(node) || ts.isNewExpression(node) ? writtenCall(node) : undefined;
    if (text === undefined) ts.forEachChild(node, visit);
    else edits.push(callReplacement(node as ts.CallExpression | ts.NewExpression, text));
  };
  const writtenCall = (call: ts.CallExpression | ts.NewExpression): string | undefined => {
    if (call.arguments?.some(suspendsCaller)) return undefined;
    const made = facts.isOnlyScript ? functionConstructorCall(call, rewrite) : undefined;
    if (made !== undefined) return made;
    if (ts.isNewExpression(call)) return madeFunction(call);
    if (facts.isOnlyScript && facts.runsScript(call)) return furtherScript(call, rewrite);
    const isHeld = mayCallHeldEval(call, holders);
    const inlined = inlinedCall(call, isHeld, rewrite);
    if (inlined !== undefined && (isHeld || facts.mayReplaceEval))
      return guardedEvalCall(call, inlined, rewrite.declaring.has(call));
    return inlined ?? functionThroughCall(call, facts.isBuiltin, make) ?? madeFunction(call);
  };
  const make = (texts: readonly string[]) => functionOfTexts(texts, rewrite);
  const madeFunction = (call: ts.CallExpression | ts.NewExpression) =>
    facts.isOnlyScript ? convertedFunctionCall(call, rewrite) : undefined;
  visit(file);
  for (const body of rewrite.ownEval)
    edits.push(insertion(body.getStart() + 1, ` var eval = ${callMadeAtScriptStart(rewrite, "() => eval")};`));
  const first = file.statements.find((statement) => !isStringStatement(statement));
  const made = [...edits.map(({ text }) => text), ...rewrite.atScript];
  const start = (made.some(asksForBuiltInEval) ? BUILT_IN_EVAL_CAPTURE : "") + rewrite.atScript.join("");
  if (start) edits.unshift(insertion(first?.getStart(file) ?? file.end, start));
  // Each function's fresh `var`s stand at the end of its body: nothing reads them before their eval.
  for (const [body, names] of rewrite.fresh) edits.push(insertion(body.end - 1, `\nvar ${[...names].join(", ")};`));
  edits.push(...parameterVarEdits(rewrite.inParameters));
  for (const [{ pos }, names] of rewrite.late) edits.push(insertion(pos, `\nlet ${names.join(", ")};`));
  return edits;
}

/** Where an indirect text would find the instance or the class as its `this` (#9208 gives it the script's). */
const inFieldInitializer = (call: ts.CallExpression): boolean =>
  ts.findAncestor(call, ts.isPropertyDeclaration) !== undefined;

/**
 * The expression in place of `call`, one of the global `eval` or of a value that may be it (`isHeld`).
 * An optional call stays where `eval` may be gone: its chain would end there, which no expression in its place does.
 */
function inlinedCall(call: ts.CallExpression, isHeld: boolean, rewrite: EvalRewrite): string | undefined {
  const { facts } = rewrite;
  const callee = globalEvalCallee(call);
  if (!isHeld && !(callee && calleeIsUnshadowedGlobal(call, "eval", callee.evalIdentifier))) return undefined;
  if (callee && !facts.mayReplaceEval && !facts.isBuiltin(callee.evalIdentifier)) return undefined;
  // What the held eval is written as names `eval` itself.
  if (isHeld && bindsNameAt(call, "eval")) return undefined;
  if (call.questionDotToken && (facts.mayReplaceEval || inFieldInitializer(call))) return undefined;
  const [source, ...ignored] = call.arguments;
  if (!source) return "void 0";
  const { isRejected, run, throws } = textsAt(call, callee?.direct === true, isHeld, rewrite);
  const checked = (argument: string, guesses: readonly string[]): string =>
    checkedArgument(
      argument,
      whereExpected(guesses, {
        is: isValue,
        run: (text) => (fitsProgram(text) ? run(text, "guess") : undefined),
        isRejected,
        throws,
      }),
    );
  if (ts.isSpreadElement(source) || !constantTexts(ignored)) {
    const guess = call.arguments.map((argument) => constantStringValue(argument)).find((text) => text !== undefined);
    return checked(`[${call.arguments.map((argument) => argument.getText()).join(", ")}][0]`, guess ? [guess] : []);
  }
  const held = constantStringValue(source, (node) => (ts.isIdentifier(node) ? heldText(node, call) : undefined));
  if (held !== undefined) return run(held, "eval");
  const partly = partlyKnownRun(source, (text) => run(text, "guess"), asEvalValue);
  return partly ?? checked(source.getText(), guessedTexts([source], call).flat());
}

/** What a constant text does at `call`: whether it certainly throws a SyntaxError, what runs it, and what throws. */
function textsAt(call: ts.CallExpression, isDirect: boolean, isHeld: boolean, rewrite: EvalRewrite) {
  const { facts } = rewrite;
  const siteOf = (text: string) => evalTextSite(call, isDirect, text);
  const throws = () => (facts.isOnlyScript ? thrownSyntaxError(rewrite) : undefined);
  const isRejected = (text: string): boolean => {
    const site = siteOf(text);
    return site !== undefined && rejectsScript(call, site, facts.isValidScript);
  };
  const run = (constant: string, kind: TextKind): string | undefined => {
    const isSloppy = siteOf(constant)?.script.evalIsStrict === false;
    const text = withOwnEvals(isSloppy ? withoutOctalLiterals(constant) : constant, rewrite, false);
    const site = siteOf(text);
    if (!site) return undefined;
    // The later stages know this error of a plain call.
    if (rejectsEvalSite(call, site)) return isHeld || call.questionDotToken ? INVALID_TEXT : undefined;
    if (isRejected(text)) return throws();
    const vars = kind === "eval" && isValidEvalSite(site) ? parameterVars(call, site, rewrite) : undefined;
    return vars
      ? runInParameters(call, textWithOwnNames(site, vars), vars, rewrite)
      : inlinedText(call, site, rewrite, kind);
  };
  return { isRejected, run, throws };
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

const isValue = (text: string): string => `${WRITTEN_VALUE} === ${JSON.stringify(text)}`;

/** The value of `source` where it is no string (§19.2.1.1 step 2); a text not `expected` goes to `eval` as a value. */
const checkedArgument = (source: string, expected: string): string =>
  `((${WRITTEN_VALUE}) => ${expected}` +
  `typeof ${WRITTEN_VALUE} === "string" ? ${asEvalValue(WRITTEN_VALUE)} : ${WRITTEN_VALUE})(${source})`;

/** The call of `eval` as a value with `text`, which aborts at any string (`guardedEvalCall`). */
const asEvalValue = (text: string): string => `((${WRITTEN_VALUE}_eval) => ${WRITTEN_VALUE}_eval(${text}))(eval)`;
