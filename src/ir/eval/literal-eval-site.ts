// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The call of the realm's `eval` with one constant text, which every use of a literal eval starts from. */
import { exactGlobalEvalCall } from "../../eval-call-shape.js";
import {
  breaksScriptRules,
  evalTextCertainlyThrows,
  foldedEvalStaticSyntaxError,
  hasHtmlLikeComment,
  hasScriptOnlyEarlyError,
  parseEvalSource,
  type ParsedEvalScript,
  sloppyScriptCertainlyThrows,
} from "../../frontend/eval/script.js";
import { isCommaExpression } from "../../shared/binding-writes.js";
import {
  foldedEvalDeclarationNames,
  type FoldedEvalDeclarationNames,
  scriptGlobalDeclarations,
} from "../../shared/eval-declaration-names.js";
import { isStrictContext } from "../../shared/is-strict-function.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { ts } from "../../ts-api.js";
import { namesBeforeScript, resolvesToSourceBinding } from "../analysis/ast-scope.js";
import { collidesWithCallerLexical } from "./caller-lexical-collision.js";

/** Whether a scope around `node`, other than a `with`, or its script binds `name`, which no identifier there spells. */
export function bindsNameAt(node: ts.Node, name: string): boolean {
  const script = node.getSourceFile();
  return (
    namesBeforeScript(node).has(name) ||
    scriptGlobalDeclarations(script).names.includes(name) ||
    scriptGlobalLexicalNames(script).some(({ text }) => text === name)
  );
}

/** The site calls (or constructs) the global `name`, unshadowed: no scope of its source and no `with` binds it. */
export function calleeIsUnshadowedGlobal(
  site: ts.CallExpression | ts.NewExpression,
  name: string,
  callee = site.expression,
): boolean {
  return (
    ts.isIdentifier(callee) && callee.text === name && !resolvesToSourceBinding(callee) && !isInWithBody(site, true)
  );
}

/** A literal eval site of the realm's `eval`: its one constant text parsed as PerformEval parses it at the site. */
export interface LiteralEvalSite {
  readonly direct: boolean;
  /** The reference to `eval`, inside the comma of an indirect call. */
  readonly callee: ts.Identifier;
  readonly source: ts.Expression;
  readonly text: string;
  readonly script: ParsedEvalScript;
  readonly names: FoldedEvalDeclarationNames;
  /** The refusal check (`foldedEvalStaticSyntaxError`), whose every parse diagnostic and early error counts, or the proof. */
  readonly mayThrow: boolean;
  /** An otherwise valid text has an error that the scopes around the call give it: the site throws. */
  readonly callerRejects: boolean;
}

/**
 * The call as a literal eval site: it calls the unshadowed global `eval` with one constant text that holds no
 * HTML-like comment (its TypeScript parse is not the Script the spec parses). A direct eval inherits its caller's
 * strictness, an indirect one never does (§19.2.1.1 PerformEval step 2). Every eval site kind starts from it.
 */
export function literalEvalSite(call: ts.CallExpression): LiteralEvalSite | undefined {
  const shape = exactGlobalEvalCall(call);
  if (!shape || !calleeIsUnshadowedGlobal(call, "eval", shape.evalIdentifier)) return undefined;
  const text = constantStringValue(shape.source);
  const site = text === undefined ? undefined : evalTextSite(call, shape.direct, text);
  return site && { ...site, callee: shape.evalIdentifier, source: shape.source };
}

/** What a call of the realm's `eval` with the constant `text` runs, whatever names the function there. */
export type EvalTextSite = Omit<LiteralEvalSite, "callee" | "source">;

/** `around` is the call whose surroundings allow `super` and the like: another than `call` where that is in an eval text. */
export function evalTextSite(
  call: ts.CallExpression,
  direct: boolean,
  text: string,
  around = call,
): EvalTextSite | undefined {
  if (hasHtmlLikeComment(text)) return undefined;
  const inheritedStrict = direct && isStrictContext(call);
  const script = parseEvalSource(text, inheritedStrict, inheritedStrict);
  const names = foldedEvalDeclarationNames(script.sourceFile);
  const ownError =
    foldedEvalStaticSyntaxError(around, direct, script, names, undefined) !== undefined ||
    evalTextCertainlyThrows(around, direct, script);
  const callerRejects = !ownError && !script.evalIsStrict && collidesWithCallerLexical(call, direct, names.varNames);
  return {
    direct,
    text,
    script,
    names,
    mayThrow: ownError || callerRejects,
    callerRejects,
  };
}

/** No error of the text is known, so that it may be written into the program. */
export const isValidEvalSite = ({ mayThrow, script }: EvalTextSite): boolean =>
  !mayThrow && !hasScriptOnlyEarlyError(script.sourceFile);

/** The text of the site as strict code, where it is valid there. */
export function strictEvalScript(call: ts.CallExpression, { text, names }: EvalTextSite): ParsedEvalScript | undefined {
  const script = parseEvalSource(text, true, true);
  return foldedEvalStaticSyntaxError(call, false, script, names, undefined) === undefined ? script : undefined;
}

/**
 * Whether the call is a literal eval site whose text PerformEval certainly rejects before running anything of it
 * (`evalTextCertainlyThrows`, a proof; the sibling kinds refuse on the looser `mayThrow`, which it implies).
 */
export function rejectsLiteralEvalText(call: ts.CallExpression): boolean {
  const site = literalEvalSite(call);
  return !!site && rejectsEvalSite(call, site);
}

export const rejectsEvalSite = (call: ts.CallExpression, site: EvalTextSite): boolean =>
  site.callerRejects || evalTextCertainlyThrows(call, site.direct, site.script);

/** The same by the early errors too that `isValidScript` knows. */
export const rejectsScript = (
  call: ts.CallExpression,
  site: EvalTextSite,
  isValidScript: (text: string) => boolean,
): boolean => rejectsEvalSite(call, site) || breaksScriptRules(site.script.sourceFile, isValidScript);

/**
 * The expression's value is discarded: through parentheses, it is the expression of an expression statement, the
 * operand of `void`, the left operand of a comma, or the right operand of a comma or an arm of a conditional whose own
 * value is discarded. from-ast lowers each of these in statement position (`lowerDiscardedExpression`), which a called
 * eval source needs, for its call returns nothing. A for head's expressions are values, and so is each clause of
 * an incrementor's comma list (`lowerForUpdateExpr` splits it before `lowerDiscardedExpression` could see the comma).
 */
export function discardsValue(expression: ts.Expression): boolean {
  let node = expression;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return true;
  if (ts.isBinaryExpression(parent) && isCommaExpression(parent))
    return !incrementorClause(parent) && (parent.left === node || discardsValue(parent));
  return ts.isConditionalExpression(parent) && parent.condition !== node && discardsValue(parent);
}

/** The comma is the for incrementor or, through unparenthesized commas, one of its clauses. */
function incrementorClause(comma: ts.BinaryExpression): boolean {
  let node: ts.Expression = comma;
  while (ts.isBinaryExpression(node.parent) && isCommaExpression(node.parent)) node = node.parent;
  return ts.isForStatement(node.parent) && node.parent.incrementor === node;
}

/** The sloppy global text `text`; undefined where it certainly throws a SyntaxError. */
export function validSloppyScript(text: string): ts.SourceFile | undefined {
  const file = ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return sloppyScriptCertainlyThrows(file) ? undefined : file;
}
