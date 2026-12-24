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
import { ts } from "../../ts-api.js";
import { globalEvalCallee } from "../../eval-call-shape.js";
import type { ParsedEvalScript } from "../../frontend/eval/script.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { sourceWritesMemberNamed } from "../../shared/intrinsic-prototype-writes.js";
import { hasUseStrictPrologue, isStrictContext } from "../../shared/is-strict-function.js";
import { constantStringValue, constantTexts } from "../../shared/literal-string-value.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { isStringStatement } from "../../shared/use-strict-directive.js";
import { insertion, type TextEdit, textMark } from "../../shared/written-over-source.js";
import { convertedFunctionCall } from "./converted-function-call.js";
import { completionEdits, holdsOnlyExpressions } from "./eval-completion.js";
import { declarationEdits } from "./eval-declaration-edits.js";
import { placeNames, textMayName } from "./eval-name-places.js";
import { functionThroughCall, mayCallHeldEval, namesHoldingEval } from "./eval-value-calls.js";
import { guessedTexts } from "./guessed-texts.js";
import { asksForBuiltInEval, BUILT_IN_EVAL_CAPTURE, callReplacement, guardedEvalCall } from "./guarded-eval-call.js";
import {
  calleeIsUnshadowedGlobal,
  discardsValue,
  type EvalTextSite,
  evalTextSite,
  isValidEvalSite,
  rejectsEvalSite,
} from "./literal-eval-site.js";
import { functionLeavingItsScope } from "./literal-dynamic-code.js";
import { withOwnEvals } from "./nested-eval-texts.js";
import { meansTheSameStrict } from "./strict-eval-text.js";
import {
  bindsTheSameAtCall,
  callerBody,
  hasOtherMeaningInCaller,
  heldText,
  namesLaterParameter,
} from "./text-at-call.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** What the caller knows of the program the evals run in. */
export interface InlineEvalFacts {
  /** No code binds or replaces the global built-in that `name` names. */
  readonly isBuiltin: (name: ts.Identifier) => boolean;
  /** Code may enumerate the global object or read a member of it that the source does not spell. */
  readonly observesGlobalObject: boolean;
  /** Code may replace it by a key that the source does not spell. */
  readonly mayReplaceEval: boolean;
  /** No other script or module of the program runs before the file. */
  readonly isOnlyScript: boolean;
  /** The call has the host run its first argument as a further Script of the realm. */
  readonly runsScript: (call: ts.CallExpression) => boolean;
}

/** The edits that write every literal eval of `file` that can run in its caller there. */
export function inlinedEvalEdits(file: ts.SourceFile, facts: InlineEvalFacts): readonly TextEdit[] {
  const edits: TextEdit[] = [];
  // The names the rewrite makes are no names of the program.
  if (!/eval|Function/.test(file.text) || file.text.includes(WRITTEN_NAME_PREFIX)) return edits;
  const holders = facts.isOnlyScript ? namesHoldingEval(file) : NONE;
  const written: Written = { fresh: new Map(), declaring: new Set(), atScript: [] };
  const visit = (node: ts.Node): void => {
    const text = ts.isCallExpression(node) || ts.isNewExpression(node) ? writtenCall(node) : undefined;
    if (text === undefined) ts.forEachChild(node, visit);
    else edits.push(callReplacement(node as ts.CallExpression | ts.NewExpression, text));
  };
  const writtenCall = (call: ts.CallExpression | ts.NewExpression): string | undefined => {
    if (ts.isNewExpression(call)) return madeFunction(call);
    if (facts.isOnlyScript && facts.runsScript(call)) return furtherScript(call, facts, written);
    const isHeld = mayCallHeldEval(call, holders);
    const inlined = inlinedCall(call, isHeld, facts, written);
    if (inlined !== undefined && (isHeld || facts.mayReplaceEval))
      return guardedEvalCall(call, inlined, written.declaring.has(call));
    return inlined ?? functionThroughCall(call, facts.isBuiltin, make) ?? madeFunction(call);
  };
  const make = (texts: readonly string[]) => functionOfTexts(texts, file, facts, written);
  const madeFunction = (call: ts.CallExpression | ts.NewExpression) =>
    facts.isOnlyScript ? convertedFunctionCall(call, facts.isBuiltin, make) : undefined;
  visit(file);
  const first = file.statements.find((statement) => !isStringStatement(statement));
  const made = [...edits.map(({ text }) => text), ...written.atScript];
  const start = (made.some(asksForBuiltInEval) ? BUILT_IN_EVAL_CAPTURE : "") + written.atScript.join("");
  if (start) edits.unshift(insertion(first?.getStart(file) ?? file.end, start));
  // Each function's fresh `var`s stand at the end of its body: nothing reads them before their eval.
  for (const [body, names] of written.fresh) edits.push(insertion(body.end - 1, `\nvar ${[...names].join(", ")};`));
  return edits;
}

/** What the evals written so far need outside their calls. */
interface Written {
  /** The `var`s each function body gets. */
  readonly fresh: Map<ts.Node, Set<string>>;
  /** The calls whose texts have `var`s among those. */
  readonly declaring: Set<ts.CallExpression>;
  /** The functions the script's start gets, which run texts of the global scope. */
  readonly atScript: string[];
}

const NONE: ReadonlySet<string> = new Set();

/** The expression in place of `call`, one of the global `eval` or of a value that may be it (`isHeld`). */
function inlinedCall(
  call: ts.CallExpression,
  isHeld: boolean,
  facts: InlineEvalFacts,
  written: Written,
): string | undefined {
  const callee = globalEvalCallee(call);
  if (!isHeld && !(callee && calleeIsUnshadowedGlobal(call, "eval", callee.evalIdentifier))) return undefined;
  if (callee && !facts.isBuiltin(callee.evalIdentifier)) return undefined;
  const [source, ...ignored] = call.arguments;
  if (!constantTexts(ignored)) return undefined;
  if (!source) return "void 0";
  const direct = callee?.direct === true;
  const run = (text: string) =>
    runOfText(call, withOwnEvals(text, facts.mayReplaceEval), direct, isHeld, facts, written);
  const held = constantStringValue(source, (name) => heldText(name, call));
  if (held !== undefined) return run(held);
  const [guess] = guessedTexts([source], call) ?? [];
  const expected = guess === undefined ? undefined : run(guess);
  return checkedArgument(source, expected === undefined ? undefined : { text: guess!, run: expected });
}

const VALUE = `${WRITTEN_NAME_PREFIX}value`;

/** The value of `source` where it is no string (§19.2.1.1 step 2); a string runs as `expected` or goes to `eval` as a value. */
const checkedArgument = (source: ts.Expression, expected: { text: string; run: string } | undefined): string =>
  `((${VALUE}) => ${expected ? `${VALUE} === ${JSON.stringify(expected.text)} ? ${expected.run} : ` : ""}` +
  `typeof ${VALUE} === "string" ? ((${VALUE}_eval) => ${VALUE}_eval(${VALUE}))(eval) : ${VALUE})(${source.getText()})`;

/** The expression that runs `text` in place of `call`, which throws where the text is no Script. */
function runOfText(
  call: ts.CallExpression,
  text: string,
  direct: boolean,
  isHeld: boolean,
  facts: InlineEvalFacts,
  written: Written,
): string | undefined {
  const site = evalTextSite(call, direct, text);
  if (!site) return undefined;
  if (isHeld && rejectsEvalSite(call, site)) return `(0, eval)(${JSON.stringify(text)})`;
  return inlinedText(call, site, facts, written);
}

/**
 * The run of a further Script (§16.1.6), whose text is constant: that of an indirect eval, except that its global
 * properties are not deletable and that its lexical declarations stay. One that repeats a name of the program's own
 * script is a SyntaxError (§16.1.7 steps 3 and 4), any other has no place here.
 */
function furtherScript(call: ts.CallExpression, facts: InlineEvalFacts, written: Written): string | undefined {
  const text = call.arguments.length === 1 ? constantStringValue(call.arguments[0]!) : undefined;
  const site = text === undefined ? undefined : evalTextSite(call, false, text);
  if (!site) return undefined;
  const { sourceFile, statements } = site.script;
  const lexical = scriptGlobalLexicalNames(sourceFile).map((name) => name.text);
  const declared = new Set(scriptGlobalDeclarations(call.getSourceFile()).names);
  if (rejectsEvalSite(call, site) || lexical.some((name) => declared.has(name))) return INVALID_SCRIPT;
  if (lexical.length > 0 || statements.some(ts.isFunctionDeclaration)) return undefined;
  if (["constructor", "defineProperty"].some((asked) => sourceWritesMemberNamed(call.getSourceFile(), asked)))
    return undefined;
  return inlinedText(call, site, facts, written, false);
}

/** A call that throws the realm's SyntaxError. */
const INVALID_SCRIPT = `(0, eval)("let a, a")`;

function inlinedText(
  call: ts.CallExpression,
  site: EvalTextSite,
  facts: InlineEvalFacts,
  written: Written,
  isEval = true,
): string | undefined {
  const { script, text, direct } = site;
  if (!isValidEvalSite(site) || hasOtherMeaningInCaller(script.sourceFile)) return undefined;
  if (!direct && !script.bodyIsStrict && isStrictContext(call) && !meansTheSameStrict(call, site)) return undefined;
  const atScript = !direct && !(isEval && bindsTheSameAtCall(call, site, written.fresh));
  // An arrow function of the script has no lowering of `arguments`, an unbound name there.
  if (atScript && (!facts.isOnlyScript || textMayName(text, "arguments"))) return undefined;
  if (!atScript && namesLaterParameter(call, text)) return undefined;
  const body = direct ? callerBody(call) : undefined;
  const freshBefore = (body && written.fresh.get(body)) ?? NONE;
  const places = placeNames(call, site, freshBefore, facts.observesGlobalObject, atScript);
  const declarations =
    places && declarationEdits(script, places, !atScript && callerBody(call) ? "globalThis" : "this", isEval);
  if (!declarations) return undefined;
  const freshNames = [...places].filter(([, place]) => place === "fresh").map(([name]) => name);
  if (freshNames.length > 0) {
    written.fresh.set(body!, new Set([...freshBefore, ...freshNames]));
    written.declaring.add(call);
  }
  const expressions = holdsOnlyExpressions(script) && !script.bodyIsStrict ? expressionsOf(script) : undefined;
  const run = expressions ?? `{${completionEdits(script, !discardsValue(call), declarations)}\n}`;
  if (!atScript) return expressions ?? `(() => ${run})()`;
  const name = `${WRITTEN_NAME_PREFIX}text_${written.atScript.length}`;
  written.atScript.push(`const ${name} = () => ${run}; `);
  return `${name}()`;
}

/** The function that `texts` make. One that may not run as a script of its own stands at the script's start. */
function functionOfTexts(
  texts: readonly string[],
  file: ts.SourceFile,
  { mayReplaceEval, isOnlyScript }: InlineEvalFacts,
  { atScript }: Written,
): string {
  const canStandThere = isOnlyScript && !hasUseStrictPrologue(file.statements);
  const declaration = !canStandThere ? undefined : functionLeavingItsScope(texts);
  const code = declaration && withOwnEvals(declaration.getText(), mayReplaceEval);
  if (code === undefined || hasDirectEval(code))
    return `Function(${texts.map((text) => JSON.stringify(text)).join(", ")})`;
  const name = `${WRITTEN_NAME_PREFIX}text_${atScript.length}`;
  const expression = code.replace("function anonymous", `function ${textMark(declaration!.getText())}`);
  atScript.push(`const ${name} = () => ({ anonymous: ${expression} }).anonymous; `);
  return `${name}()`;
}

const hasDirectEval = (text: string): boolean =>
  hasOtherMeaningInCaller(ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));

/** `(0, a, b)` for the text `a; b`. */
const expressionsOf = ({ sourceFile, statements }: ParsedEvalScript): string =>
  `(0, ${statements.map((statement) => `${(statement as ts.ExpressionStatement).expression.getText(sourceFile)}\n`).join(", ")})`;
