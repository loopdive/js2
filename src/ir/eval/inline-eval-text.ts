// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The calls of `eval` and `Function` in a file whose texts are known, or may be guessed, with those texts written into
 * the file: `inlined-text.ts` says how a text runs in place of its call, `function-at-script-start.ts` where a function
 * stands that a text makes.
 */
import { globalEvalCallee } from "../../eval-call-shape.js";
import { constantTexts } from "../../shared/literal-string-value.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { isStringStatement } from "../../shared/use-strict-directive.js";
import { insertion, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { resolvesToSourceBinding } from "../analysis/ast-scope.js";
import { convertedFunctionCall } from "./converted-function-call.js";
import { storeOfBody } from "./eval-declaration-edits.js";
import { callMadeAtScriptStart, type EvalRewrite, type InlineEvalFacts, newRewrite } from "./eval-rewrite.js";
import { functionThroughCall, mayCallHeldEval, namesHoldingEval } from "./eval-value-calls.js";
import { functionConstructorCall } from "./function-constructor-calls.js";
import { functionSubclassEdits } from "./function-subclasses.js";
import { functionOfTexts } from "./function-at-script-start.js";
import { furtherScript, letsOfScripts } from "./further-script.js";
import { bodyWithExpected, fitsProgram, whereExpected } from "./expected-texts.js";
import { asksForBuiltInEval, BUILT_IN_EVAL, BUILT_IN_EVAL_CAPTURE } from "./captured-eval.js";
import { ABORT, abortsAtBuiltIn, callReplacement, guardedEvalCall } from "./guarded-eval-call.js";
import { INVALID_TEXT, thrownSyntaxError } from "./invalid-text.js";
import { inlinedText, type TextKind } from "./inlined-text.js";
import {
  calleeIsUnshadowedGlobal,
  evalTextSite,
  isValidEvalSite,
  rejectsEvalSite,
  rejectsScript,
} from "./literal-eval-site.js";
import { onlyEvalText, withOwnEvals } from "./nested-eval-texts.js";
import { OptionalVars, withOptionalReads } from "./optional-vars.js";
import {
  declaringRun,
  type ParameterVars,
  parameterVarEdits,
  parameterVars,
  textWithOwnNames,
} from "./parameter-eval-vars.js";
import { partlyKnownRun } from "./partly-known-text.js";
import { hidesGlobal } from "./sloppy-function-call.js";
import { suspendsCaller } from "./text-at-call.js";
import { reachedTexts } from "./reached-texts.js";
import { heldTextOf } from "./run-texts.js";
import { asksForRunTimeText, holdsTextRunner, runTimeTextEdits } from "./run-time-text.js";
import { codeOfValueTexts } from "./value-texts.js";
import { WRITTEN_NAME_PREFIX, WRITTEN_VALUE } from "./written-names.js";

/** The same source filter for an entire graph and for each individual rewrite. */
export const mayInlineEvalText = (file: ts.SourceFile): boolean =>
  /eval|Function|\.constructor\b/.test(file.text) && !file.text.includes(WRITTEN_NAME_PREFIX);

/** The edits that write every literal eval of `file` that can run in its caller there. */
export function inlinedEvalEdits(file: ts.SourceFile, facts: InlineEvalFacts): readonly TextEdit[] {
  const optional = new OptionalVars();
  let edits: readonly TextEdit[];
  // A name that came up in one text is optional in those before it too.
  do {
    optional.grew = false;
    edits = editsWith(file, facts, optional);
  } while (optional.grew);
  return withOptionalReads(file, edits) ?? editsWith(file, facts, undefined);
}

function editsWith(
  file: ts.SourceFile,
  facts: InlineEvalFacts,
  optional: OptionalVars | undefined,
): readonly TextEdit[] {
  const edits: TextEdit[] = [];
  // The names the rewrite makes are no names of the program.
  if (!mayInlineEvalText(file)) return edits;
  const holders = facts.isOnlyScript ? namesHoldingEval(file) : new Set<string>();
  const rewrite = newRewrite(file, facts, holders, letsOfScripts(file, facts), optional);
  /** The calls with code for the texts that they give `eval`, and those with code for a constructor's. */
  const written = { evals: new Set<ts.Node>(), constructors: new Set<ts.Node>() };
  const visit = (node: ts.Node): void => {
    if (facts.isOnlyScript && ts.isClassLike(node)) edits.push(...functionSubclassEdits(node, rewrite));
    const site = ts.isCallExpression(node) || ts.isNewExpression(node) ? node : undefined;
    const made = site && madeByConstructor(site);
    const text = made ?? (site && writtenCall(site));
    if (text !== undefined) {
      written.constructors.add(node);
      if (made === undefined) written.evals.add(node);
      edits.push(callReplacement(node as ts.CallExpression | ts.NewExpression, text));
      return;
    }
    if (ts.isCallExpression(node) && callsOwnEval(node, facts)) {
      written.evals.add(node);
      edits.push(...abortsAtBuiltIn(node));
    } else if (site) edits.push(...runTimeTextEdits(site, facts));
    ts.forEachChild(node, visit);
  };
  const madeByConstructor = (call: ts.CallExpression | ts.NewExpression): string | undefined =>
    facts.isOnlyScript && !call.arguments?.some(suspendsCaller) ? functionConstructorCall(call, rewrite) : undefined;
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
  const make = (texts: readonly string[]) => functionOfTexts(texts, rewrite);
  const madeFunction = (call: ts.CallExpression | ts.NewExpression) =>
    facts.isOnlyScript ? convertedFunctionCall(call, rewrite) : undefined;
  visit(file);
  const valueTexts = codeOfValueTexts(rewrite, written, (site, text) =>
    fitsProgram(text) ? textsAt(site, false, true, rewrite).run(text, "value") : undefined,
  );
  if (valueTexts) edits.push(insertion(file.end, valueTexts));
  for (const body of rewrite.ownEval)
    edits.push(insertion(body.getStart() + 1, ` var eval = ${callMadeAtScriptStart(rewrite, "() => eval")};`));
  const first = file.statements.find((statement) => !isStringStatement(statement));
  const made = [...edits.map(({ text }) => text), ...rewrite.atScript];
  const runsTexts = facts.isOnlyScript && (made.some(asksForRunTimeText) || holdsTextRunner(file));
  const start =
    (made.some(asksForBuiltInEval) ? BUILT_IN_EVAL_CAPTURE : "") +
    (runsTexts ? (facts.runTimeText?.scriptScope(file) ?? "") : "") +
    rewrite.atScript.join("");
  if (start) edits.unshift(insertion(first?.getStart(file) ?? file.end, start));
  // Each function's fresh `var`s stand at the end of its body: nothing reads them before their eval.
  for (const [body, names] of rewrite.fresh) edits.push(insertion(body.end - 1, `\nvar ${[...names].join(", ")};`));
  for (const [body, names] of rewrite.pastWith)
    edits.push(insertion(body.end - 1, `\n${[...names].map(storeOfBody).join(" ")}`));
  if (optional) edits.push(...optional.declarations());
  edits.push(...parameterVarEdits(rewrite.inParameters));
  for (const [{ pos }, names] of rewrite.late) edits.push(insertion(pos, `\nlet ${[...names].join(", ")};`));
  return edits;
}

/**
 * Whether `call` has a callee `eval` that the program binds: a direct eval of an unknown text if that holds the realm's.
 * Where the script itself binds the name, nothing gives the program that function from its start.
 */
const callsOwnEval = (call: ts.CallExpression, { isOnlyScript }: InlineEvalFacts): boolean =>
  isOnlyScript &&
  isDirectEvalCall(call) &&
  !call.questionDotToken &&
  !isInWithBody(call, true) &&
  !call.arguments.some(suspendsCaller) &&
  resolvesToSourceBinding(skipOuterExpressions(call.expression) as ts.Identifier) &&
  !hidesGlobal(call.getSourceFile(), "eval");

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
  // Nothing gives the program the realm's function from its start (`callOfOwnEval`).
  if (isHeld && hidesGlobal(rewrite.file, "eval")) return undefined;
  if (call.questionDotToken && (facts.mayReplaceEval || inFieldInitializer(call))) return undefined;
  const [source, ...ignored] = call.arguments;
  if (!source) return "void 0";
  const isDirect = callee?.direct === true;
  const { isRejected, run, throws } = textsAt(call, isDirect, isHeld, rewrite);
  // As a value `eval` has no scopes of a call.
  const otherText = facts.runTimeText
    ? (text: string) => facts.runTimeText!.around(call, isDirect).join(text)
    : isDirect
      ? () => ABORT
      : asEvalValue;
  const checked = (argument: string): string => {
    const texts = facts.isHostsEval(call) ? [] : reachedTexts(call).texts.map(([text]) => text!);
    const runGuess = (text: string) => (fitsProgram(text) ? run(text, "guess") : undefined);
    const expected = whereExpected(texts, { ...TEXTS_OF_VALUE, run: runGuess, isRejected, throws });
    return checkedArgument(argument, expected, !facts.runTimeText && rewrite.declaring.has(call), otherText);
  };
  if (ts.isSpreadElement(source) || !constantTexts(ignored)) {
    return checked(`[${call.arguments.map((argument) => argument.getText()).join(", ")}][0]`);
  }
  const held = heldTextOf(source, call);
  if (held !== undefined) return run(held, "eval");
  const partly = partlyKnownRun(source, (text) => run(text, "guess"), otherText);
  return partly ?? checked(source.getText());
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
  const thrown = () => throws() ?? INVALID_TEXT;
  const run = (text: string, kind: TextKind): string | undefined => {
    const given = siteOf(text);
    if (!given) return undefined;
    // The later stages know this error of a plain call.
    const mayStay = kind === "eval" && !isHeld && !call.questionDotToken && !facts.mayReplaceEval;
    if (mayStay && rejectsEvalSite(call, given)) return undefined;
    if (isRejected(text)) return thrown();
    const inner = isDirect && !isHeld && !facts.mayReplaceEval ? onlyEvalText(given.script.sourceFile) : undefined;
    if (inner !== undefined) return isRejected(inner) ? thrown() : run(inner, kind);
    const strictness = given.script.evalIsStrict ? "strict" : undefined;
    const site = siteOf(withOwnEvals(text, rewrite, strictness, isDirect ? call : undefined));
    if (!site) return undefined;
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

/** How the value of an argument compares with a text: one that is no string is equal to none, and before none. */
const TEXTS_OF_VALUE = {
  is: (text: string): string => `${WRITTEN_VALUE} === ${JSON.stringify(text)}`,
  keyOf: (text: string): string => text,
  isBefore: (key: string): string =>
    `typeof ${WRITTEN_VALUE} === "string" && ${WRITTEN_VALUE} < ${JSON.stringify(key)}`,
};

/**
 * The value of `source` where it is no string (§19.2.1.1 step 2); a text not `expected` goes to `eval` as a value. A
 * caller that has the `var`s of the texts (`isDeclaring`) cannot go on without them (`guardedEvalCall`).
 */
const checkedArgument = (
  source: string,
  expected: string,
  isDeclaring: boolean,
  otherText: (text: string) => string,
): string => {
  const otherwise = isDeclaring
    ? ABORT
    : `typeof ${WRITTEN_VALUE} === "string" ? ${otherText(WRITTEN_VALUE)} : ${WRITTEN_VALUE}`;
  return `((${WRITTEN_VALUE}) => ${bodyWithExpected(expected, otherwise)})(${source})`;
};

/** The call of `eval` as a value with `text`, which has code for the texts of `value-texts.ts`. */
const asEvalValue = (text: string): string => `${BUILT_IN_EVAL}(${text})`;
