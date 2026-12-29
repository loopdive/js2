// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7487, #8141) The texts of a `Function` site: which arguments make one, whether CreateDynamicFunction accepts it,
 * and the declaration it becomes as a script of the program. (#9132) A `Function` text sees nothing of where its site
 * stands, only the global scope, so a site of any source of the program has one, not the entry's alone. The rules a
 * `Function` text shares with an `eval` text, on its callee and on what a separate script may hold, stand here too.
 */
import {
  breaksScriptRules,
  hasOctalLiteral,
  hasScriptOnlyEarlyError,
  htmlCommentsAsLineComments,
  parseEvalSource,
  sloppyScriptCertainlyParses,
  sloppyScriptCertainlyThrows,
  sloppyScriptHasStaticSyntaxError,
} from "../../frontend/eval/script.js";
import { fitsFunctionSourceText, functionSourceText } from "../../shared/contracts/function-source-text.js";
import { primitiveToStringValue } from "../../shared/literal-string-value.js";
import { ts } from "../../ts-api.js";
import { precedingStringBinding } from "../analysis/first-evaluation.js";
import type { FunctionKeyword } from "./function-kinds.js";
import { leavesOwnScope, storesNone, type StoresProperty } from "./function-text-scope.js";
import { calleeIsUnshadowedGlobal } from "./literal-eval-site.js";
import { fitsNoFile, MAX_TEXTS, reachedTexts, slicedScriptBodies } from "./reached-texts.js";
import { suspendsCaller } from "./text-at-call.js";

export type FunctionSite = ts.CallExpression | ts.NewExpression;

/** Only external samples are replayed. A source-derived body is local to its file. */
export interface FunctionObservation {
  readonly observedArguments: readonly string[];
  readonly observedIndex: number;
}

/** The text of a `Function` site as a declaration. */
export interface FunctionSiteText extends Partial<FunctionObservation> {
  readonly site: FunctionSite;
  readonly text: string;
  /** (#8907) The arguments the text was made of where it is only a candidate of its site (`reachedTexts`). */
  readonly pieces?: readonly string[];
}

/** The prefix of a dynamic function's synthesized name; no other identifier of a program may use it. */
export const DYNAMIC_FUNCTION_PREFIX = "__js2wasm_dynamic_function_";

/** Whether `node` is the declaration a `Function` site's text became, which only that site makes a value of. */
export const isDynamicFunction = (node: ts.Node): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) &&
  node.name?.text.startsWith(DYNAMIC_FUNCTION_PREFIX) === true &&
  /^\d+$/.test(node.name.text.slice(DYNAMIC_FUNCTION_PREFIX.length));

/** The one declaration a `function` source holds: the receipt matched its text with a qualifying site's. */
export function literalFunctionDeclaration(source: ts.SourceFile): ts.FunctionDeclaration {
  return source.statements[0] as ts.FunctionDeclaration;
}

/** Whether an identifier of `sourceFile` uses the prefix the dynamic functions' synthesized names are made of. */
export function usesReservedDynamicFunctionPrefix(sourceFile: ts.SourceFile): boolean {
  return sourceFile.text.includes(DYNAMIC_FUNCTION_PREFIX) && reservedPrefixIdentifier(sourceFile, undefined);
}

/**
 * The rules every literal text without a static SyntaxError keeps to run as a separate script of the program,
 * whatever its kind. Its parse has no Script-only early error. It stores into no identifier and binds no `var`,
 * `let`, `const` or class (`bindsOrEvaluates`): the proofs over a script binding see only the writes in its own file.
 * (#8141) What a dynamic function's `own` declaration binds is its own (`leavesOwnScope`). `reachesOut`: the text does
 * more than its kind allows. It does not name the reserved prefix, other than as the `own` declaration's name. The
 * Prepared entry also keeps a text only when the compile's gates pass it as they pass an entry
 * (`test262-prepared-entry.ts`).
 */
export function isSeparateScript(
  sourceFile: ts.SourceFile,
  reachesOut: boolean,
  own?: ts.FunctionDeclaration,
): boolean {
  return (
    !reachesOut &&
    !hasOctalLiteral(sourceFile) &&
    !hasScriptOnlyEarlyError(sourceFile) &&
    !reservedPrefixIdentifier(sourceFile, own?.name)
  );
}

/**
 * A separate script that is also what CreateDynamicFunction's separate parses accept (`fitsFunctionSourceText`). Only
 * the assembled declaration is checked for early errors, never a wrapper of the parameters alone: an arrow wrapper
 * would reject sloppy duplicate parameters (`Function("a,a", "return a")` is valid). An early error the shared checks
 * miss fails the compile's own gates on the joined source, as an eval text's does.
 */
function functionTextIsValid(text: string, name: string, parameters: string, storesProperty: StoresProperty): boolean {
  const { sourceFile } = parseEvalSource(text, false, false);
  if (!holdsFunctionText(sourceFile, name, parameters)) return false;
  const own = literalFunctionDeclaration(sourceFile);
  return isSeparateScript(sourceFile, leavesOwnScope(own, storesProperty), own);
}

/**
 * The declaration of the function that `texts` make (§20.2.1.1.1); "error" where they certainly make none, and
 * undefined where neither is known.
 */
export function declarationOfTexts(
  texts: readonly string[],
  keyword: FunctionKeyword,
): ts.FunctionDeclaration | "error" | undefined {
  const pieces = functionPieces(texts);
  if (!pieces) return undefined;
  const sourceFile = parsedPieces(pieces, keyword);
  if (sloppyScriptCertainlyThrows(sourceFile)) return "error";
  const isOne = holdsFunctionText(sourceFile, "anonymous", pieces.parameters, keyword);
  // Parameters and a body that parse by themselves make one function (`fitsFunctionSourceText`).
  if (!isOne && sloppyScriptCertainlyParses(sourceFile)) return "error";
  if (!isOne || hasScriptOnlyEarlyError(sourceFile)) return undefined;
  const declaration = literalFunctionDeclaration(sourceFile);
  // TypeScript's parse leaves this error (§15.5.1, §15.8.1) to its checker.
  return declaration.parameters.some(suspendsCaller) ? "error" : declaration;
}

/**
 * The declaration of the function that `texts` make where it may not run as a separate script of the program, because
 * it reads `eval`, stores into a global or has a literal of sloppy code alone.
 */
export function functionLeavingItsScope(texts: readonly string[]): ts.FunctionDeclaration | undefined {
  const declaration = declarationOfTexts(texts, "function");
  if (typeof declaration !== "object") return undefined;
  return hasOctalLiteral(declaration.getSourceFile()) || leavesOwnScope(declaration, storesNone)
    ? declaration
    : undefined;
}

/** The declaration of the function that `texts` certainly make. */
export function certainDeclaration(
  texts: readonly string[],
  isValidScript: (text: string) => boolean,
): ts.FunctionDeclaration | undefined {
  const pieces = functionPieces(texts);
  const sourceFile = pieces && parsedPieces(pieces, "function");
  return sourceFile &&
    sloppyScriptCertainlyParses(sourceFile) &&
    isValidScript(sourceFile.text) &&
    spansOneFunction(sourceFile, "anonymous", pieces.parameters)
    ? literalFunctionDeclaration(sourceFile)
    : undefined;
}

/** The text, free of static errors, holds the declaration of the function `name` with `parameters` alone. */
function holdsFunctionText(
  sourceFile: ts.SourceFile,
  name: string,
  parameters: string,
  keyword?: FunctionKeyword,
): boolean {
  return !sloppyScriptHasStaticSyntaxError(sourceFile) && spansOneFunction(sourceFile, name, parameters, keyword);
}

/** Of a text whose parse has no error. */
function spansOneFunction(
  sourceFile: ts.SourceFile,
  name: string,
  parameters: string,
  keyword?: FunctionKeyword,
): boolean {
  // A parse without errors of a text that starts with the head of the function `name` holds that declaration first; only one with
  // more statements than it, which the span check refuses, may hold it without a body.
  const { body } = literalFunctionDeclaration(sourceFile);
  return fitsFunctionSourceText(
    sourceFile.text,
    name,
    parameters,
    sourceFile.statements.length,
    body?.getStart(sourceFile) ?? -1,
    body?.end ?? -1,
    keyword,
  );
}

/** Whether an identifier under `node`, other than `own`, starts with the dynamic functions' prefix. */
export function reservedPrefixIdentifier(node: ts.Node, own: ts.Identifier | undefined): boolean {
  if (ts.isIdentifier(node) && node !== own && node.text.startsWith(DYNAMIC_FUNCTION_PREFIX)) return true;
  return ts.forEachChild(node, (child) => reservedPrefixIdentifier(child, own)) === true;
}

/** The parameters text and the body text of a literal `Function` site. */
interface LiteralFunctionPieces {
  readonly parameters: string;
  readonly body: string;
}

/**
 * The texts a `Function` site parses, its parameters and its body (§20.2.1.1.1 steps 8-16), when it calls (or
 * constructs) the unshadowed global `Function` with arguments whose ToString evaluates no user code
 * (a primitive literal or a proven preceding string binding in a single standalone script). Each is parsed alone.
 * The body starts after a line feed, so (#8141) its HTML-like comments are
 * spelled as TypeScript parses them (`htmlCommentsAsLineComments`). Undefined otherwise.
 */
function literalFunctionPieces(site: FunctionSite, allowStringBindings: boolean): LiteralFunctionPieces | undefined {
  if (!calleeIsUnshadowedGlobal(site, "Function")) return undefined;
  const texts = argumentTexts(site, allowStringBindings);
  return texts && functionPieces(texts);
}

/** ToString of the arguments of `site`; undefined where one may run user code or is no known text. */
export function argumentTexts(site: FunctionSite, allowStringBindings: boolean): readonly string[] | undefined {
  const texts: string[] = [];
  for (const piece of site.arguments ?? []) {
    const text =
      primitiveToStringValue(piece) ??
      (allowStringBindings && ts.isIdentifier(piece) ? precedingStringBinding(piece, site) : undefined);
    if (text === undefined) return undefined;
    texts.push(text);
  }
  return texts;
}

/** The parameters and the body the argument texts of a `Function` site make; undefined where they have no such spelling. */
function functionPieces(texts: readonly string[]): LiteralFunctionPieces | undefined {
  const parameters = htmlCommentsAsLineComments(texts.slice(0, -1).join(","), false);
  const body = htmlCommentsAsLineComments(texts.at(-1) ?? "", true);
  return parameters === undefined || body === undefined ? undefined : { parameters, body };
}

/** The source of the function that `pieces` make, its declaration named `name`; undefined when it is not a valid one. */
function validFunctionText(
  pieces: LiteralFunctionPieces,
  name: string,
  storesProperty: StoresProperty,
): string | undefined {
  const text = functionSourceText(name, pieces.parameters, pieces.body);
  return functionTextIsValid(text, name, pieces.parameters, storesProperty) ? text : undefined;
}

/**
 * (#8141) Whether the site has literal pieces whose assembled declaration CreateDynamicFunction certainly rejects
 * (`sloppyScriptCertainlyThrows`): a SyntaxError of the joined text is one of the separate parses' or of the joined
 * parse, and each throws before a function exists.
 */
export function rejectsLiteralFunctionText(site: FunctionSite, allowStringBindings = false): boolean {
  const pieces = literalFunctionPieces(site, allowStringBindings);
  return pieces !== undefined && rejectsFunctionPieces(pieces);
}

/** Whether `texts` certainly make no function of `keyword`, by the early errors too that `isValidScript` knows. */
export function rejectsFunctionTexts(
  texts: readonly string[],
  keyword: FunctionKeyword,
  isValidScript: (text: string) => boolean,
): boolean {
  if (declarationOfTexts(texts, keyword) === "error") return true;
  const pieces = functionPieces(texts);
  return pieces !== undefined && breaksScriptRules(parsedPieces(pieces, keyword), isValidScript);
}

/** Whether a `Function` site with the constant arguments `texts` is one the program can hold. */
export function hasFunctionText(texts: readonly string[], storesProperty: StoresProperty): boolean {
  const pieces = functionPieces(texts);
  return pieces !== undefined && validFunctionText(pieces, "anonymous", storesProperty) !== undefined;
}

const rejectsFunctionPieces = (pieces: LiteralFunctionPieces): boolean =>
  sloppyScriptCertainlyThrows(parsedPieces(pieces, "function"));

const parsedPieces = ({ parameters, body }: LiteralFunctionPieces, keyword: FunctionKeyword): ts.SourceFile =>
  parseEvalSource(functionSourceText("anonymous", parameters, body, keyword), false, false).sourceFile;

/** (#8141) The texts a `Function` site's arguments run as code: none where it throws, undefined when unknown. */
export function literalFunctionSiteTexts(site: FunctionSite): readonly string[] | undefined {
  const pieces = literalFunctionPieces(site, true);
  if (!pieces) return undefined;
  return rejectsFunctionPieces(pieces) ? [] : [pieces.parameters, pieces.body];
}

/** The texts of `site`, the first declaration named by `index` and each other by the next one; none where it has no valid one. */
export function functionSiteTexts(
  site: FunctionSite,
  index: number,
  allowStringBindings: boolean,
  storesProperty: StoresProperty,
  inferCandidates = true,
): readonly FunctionSiteText[] {
  const literal = literalFunctionPieces(site, allowStringBindings);
  const mayBeKnown = !literal && inferCandidates && calleeIsUnshadowedGlobal(site, "Function");
  const reached = mayBeKnown && allowStringBindings ? reachedTexts(site).texts : [];
  const candidates = mayBeKnown && !reached.length ? slicedScriptBodies(site) : reached;
  const texts: FunctionSiteText[] = [];
  const add = (made: LiteralFunctionPieces | undefined, pieces?: readonly string[]) => {
    const text = made && validFunctionText(made, `${DYNAMIC_FUNCTION_PREFIX}${index + texts.length}`, storesProperty);
    if (text !== undefined) texts.push({ site, text, ...(pieces && { pieces }) });
  };
  if (literal) add(literal);
  for (const pieces of candidates) add(functionPieces(pieces), pieces);
  return texts;
}

/** A literal parameter must match. A bare template substitution produces a string
 * whose value, like the body's, is checked at run time along with the constructor. */
function matchesParameter(arg: ts.Expression, text: string): boolean {
  if (ts.isStringLiteralLike(arg)) return arg.text === text;
  return (
    ts.isTemplateExpression(arg) &&
    arg.head.text === "" &&
    arg.templateSpans.length === 1 &&
    arg.templateSpans[0]!.literal.text === ""
  );
}

function acceptsSample(site: FunctionSite, parts: readonly string[]): boolean {
  const args = site.arguments;
  return (
    !!args?.length &&
    args.length === parts.length &&
    !ts.isSpreadElement(args[args.length - 1]!) &&
    args.slice(0, -1).every((arg, i) => matchesParameter(arg, parts[i]!))
  );
}

/** Copy every argument once for both the generated declaration and its runtime guards.
 * Array.every and Array.map skip holes, which would leave an argument unguarded. */
function observedPieces(sample: readonly string[]): string[] | undefined {
  if (!Array.isArray(sample) || !sample.length) return;
  const pieces: string[] = [];
  const count = sample.length;
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(sample, i)) return;
    const piece = sample[i];
    if (typeof piece !== "string") return;
    pieces.push(piece);
  }
  return pieces;
}

/** Bound a profile before matching it against every module. Excess observations should
 * leave the normal source discovery intact, including any script URLs in the file. */
function boundedSamples(observed: readonly (readonly string[])[]): ReadonlyMap<string, FunctionObservation> {
  const samples = new Map<string, FunctionObservation>();
  let characters = 0;
  for (const sample of observed) {
    const parts = observedPieces(sample);
    if (!parts) continue;
    const key = JSON.stringify(parts);
    if (samples.has(key)) continue;
    characters += key.length;
    if (samples.size >= MAX_TEXTS || fitsNoFile(samples.size + 1, characters)) return new Map();
    samples.set(key, { observedArguments: parts, observedIndex: samples.size });
  }
  return samples;
}

/** Number literal sites in source order. Put observations last, so removing all candidates on a retry
 * preserves the names of all literal scripts, including those after a dynamic site in the same file. */
export function functionTextsOf(
  files: readonly ts.SourceFile[],
  index: number,
  observed: readonly (readonly string[])[] = [],
): readonly FunctionSiteText[] {
  const texts: FunctionSiteText[] = [];
  const dynamic: FunctionSite[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const found = functionSiteTexts(node, index + texts.length, false, storesNone, false);
      texts.push(...found);
      if (
        (observed.length || (node.arguments?.length === 1 && ts.isCallExpression(node.arguments[0]!))) &&
        !found.length &&
        !(ts.isCallExpression(node) && node.questionDotToken) &&
        calleeIsUnshadowedGlobal(node, "Function") &&
        !argumentTexts(node, false)
      )
        dynamic.push(node);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of files) if (/\bFunction\b/.test(file.text)) visit(file);
  if (!dynamic.length) return texts;
  const samples = boundedSamples(observed);
  for (const site of dynamic) {
    const add = (pieces: readonly string[], observation?: FunctionObservation) => {
      const made = functionPieces(pieces);
      const text = made && validFunctionText(made, `${DYNAMIC_FUNCTION_PREFIX}${index + texts.length}`, storesNone);
      if (text !== undefined) texts.push({ site, text, pieces, ...observation });
    };
    for (const sample of samples.values())
      if (acceptsSample(site, sample.observedArguments)) add(sample.observedArguments, sample);
    for (const pieces of slicedScriptBodies(site)) if (!samples.has(JSON.stringify(pieces))) add(pieces);
  }
  return texts;
}
