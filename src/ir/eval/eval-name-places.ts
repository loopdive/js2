// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where the names live that a literal eval text declares in its caller's variable environment (§19.2.1.3). */
import { ts } from "../../ts-api.js";
import { functionBodyBinds, isHiddenBelow, nameBoundBelow } from "../analysis/ast-scope.js";
import { annexBBlockFunctions } from "../../shared/annexb-block-functions.js";
import { identifierWritesOf, isNonReferenceName, skipOuterExpressions } from "../../shared/binding-writes.js";
import { definesOnObjectPrototype, sourceWritesMemberNamed } from "../../shared/intrinsic-prototype-writes.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { isProvidedGlobalName } from "../../shared/contracts/provided-global-name.js";
import { realmGlobalMayHold } from "../program/builtin-prototype-keys.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { collidesWithCallerLexical } from "./caller-lexical-collision.js";
import type { EvalRewrite } from "./eval-rewrite.js";
import { givenToCaller, type OptionalVar, type OptionalVars } from "./optional-vars.js";
import { bindsInListAlone, callerScope } from "./text-at-call.js";
import { type EvalTextSite, evalTextSite, literalEvalSite } from "./literal-eval-site.js";
import {
  codeMayName,
  findUse,
  heldString,
  isDirectEval,
  readsReceiver,
  runTexts,
  spellsIt,
  textMayName,
  textNames,
} from "./run-texts.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/**
 * - `caller`: the binding the caller's function or script declares already;
 * - `fresh`: a `var` the caller gets, which nothing outside the text names, or only code after the call;
 * - `late`: a `let` at the call's statement, for a name that means nothing before it, so that a read there throws the
 *   same ReferenceError;
 * - `own-eval`: the name `eval` as a `var` that starts as the global one, which the name means until the text runs;
 * - `global`: a property the text creates on the global object;
 * - `hidden`: such a property of a function, whose name means another binding: a catch parameter around the call (B.3.4)
 *   or the `let` of a further Script;
 * - `past-with`: the caller's own, for a function where the object of a `with` around the call may hold the name;
 * - `lexical`: a lexical binding of the caller, past which a block function of the text makes no `var` (B.3.2.3);
 * - an {@link OptionalVar}, for a function where the name may be there or not.
 */
export type NamePlace =
  | "caller"
  | "fresh"
  | "late"
  | "own-eval"
  | "global"
  | "hidden"
  | "past-with"
  | "lexical"
  | OptionalVar;

/** Every name that lives outside the text. Any other one only the text can mean, in one run of it. */
export type NamePlaces = ReadonlyMap<string, NamePlace>;

/**
 * Undefined where a name has no such place. `freshBefore`: what earlier evals of the caller declared so.
 * `isGuess`: another text may run instead, one that does not declare what this one does. `atScript`: the text runs in a
 * function of the script's own level, where no binding around the call hides a global one.
 */
export function placeNames(
  call: ts.CallExpression,
  site: EvalTextSite,
  freshBefore: ReadonlySet<string>,
  { facts: { observesGlobalObject, isOnlyScript }, scriptLets, optional }: EvalRewrite,
  isGuess: boolean,
  atScript: boolean,
): NamePlaces | undefined {
  const { script, direct } = site;
  const { declared, functions, places } = namesGivenTo(call, site);
  const owner = (direct && ts.findAncestor(call, opensVarScope)) || call.getSourceFile();
  const isGlobal = ts.isSourceFile(owner);
  // The object of a `with` around the call may hold the name.
  if (declared.size > 0 && isInWithBody(call, true)) {
    const isStored = (name: string) =>
      functions.has(name) &&
      name !== "arguments" &&
      callerDeclares(owner, call, name) &&
      !isHiddenBelow(call, name, owner);
    if (isGlobal || ![...declared].every(isStored)) return undefined;
    for (const name of declared) places.set(name, "past-with");
    return places;
  }
  const everyGlobalSeen = isGlobal && (observesGlobalObject || readsReceiver(script.sourceFile));
  const runsAgain = mayRunAgain(call, owner);
  const placeOf = (name: string): NamePlace | "text" | undefined => {
    if (name.startsWith(WRITTEN_NAME_PREFIX)) return "caller";
    const isFunction = functions.has(name);
    const isCallers =
      freshBefore.has(name) ||
      callerDeclares(owner, call, name) ||
      (isGlobal && !isFunction && realmKeeps(owner, name));
    if (isGlobal && !isCallers && !mayCreateGlobal(owner, name)) return undefined;
    const isHidden = !atScript && isHiddenBelow(call, name, owner);
    // A function is stored into the variable environment, past the binding that the name means at the call.
    if (isHidden && isFunction) return isGlobal && !isCallers ? "hidden" : undefined;
    const isSeen = everyGlobalSeen || namesOutside(owner, call, name);
    // The text's own binding, a property of the global object apart, is none that `delete` can remove.
    const isDeleted = deletesName(script.sourceFile, name);
    if (!isSeen && !isHidden && !runsAgain && !isDeleted) return "text";
    if (opensVarScope(owner) && bindsInListAlone(owner, name)) return undefined;
    // The `var` of an earlier eval is one that `delete` removes.
    if (isDeleted && !isGlobal && freshBefore.has(name)) return undefined;
    if (isCallers) return "caller";
    if (isGlobal) return isFunction && scriptLets.has(name) && makesPropertyOnly(call, name) ? "hidden" : "global";
    if (isDeleted) return undefined;
    if (name === "eval") return isOnlyScript && isGlobalEvalUntil(owner, call) ? "own-eval" : undefined;
    const isDeclaredFirst = () => namedOnlyAfter(owner, call, name) || !namesOutside(owner, call, name, declaresFirst);
    if (!isSeen || (!deletesName(owner, name) && isDeclaredFirst())) return "fresh";
    return !observesGlobalObject && isUnresolvableBefore(owner, call, name) ? "late" : undefined;
  };
  const body = isGlobal ? undefined : (owner as ts.FunctionLikeDeclaration).body;
  /** Whether each reference to the `name` may choose what it means. */
  const mayBeOptional = (name: string): boolean =>
    body !== undefined && isInFunctionBody(call, body) && !callerDeclares(owner, call, name) && name !== "eval";
  const isFixed = (name: string, place: NamePlace | "text" | undefined): boolean =>
    place !== undefined && !(isGuess && (place === "fresh" || place === "late") && dependsOnText(call, name));
  for (const name of declared) {
    const isOptional = body !== undefined && optional?.namesOf(body)?.has(name) === true;
    const place = isOptional ? undefined : placeOf(name);
    if (isOptional || !isFixed(name, place)) {
      if (!optional || !mayBeOptional(name)) return undefined;
      places.set(name, optional.add(body!, name));
    } else if (place !== "text") places.set(name, place!);
  }
  return places;
}

const isInFunctionBody = (call: ts.Node, body: ts.Node): boolean =>
  ts.isBlock(body) &&
  !ts.isClassStaticBlockDeclaration(body.parent) &&
  ts.findAncestor(call, (node) => node === body) !== undefined;

/**
 * The places of the names of a text of the direct eval `call` in a text, where each that the function around it does not
 * declare is optional: a name of the function around the outer eval where the text has none. Undefined where one has no
 * place.
 */
export function placesInFunction(
  call: ts.CallExpression,
  site: EvalTextSite,
  optional: OptionalVars,
): NamePlaces | undefined {
  const { declared, functions, places } = namesGivenTo(call, site);
  if (declared.size > 0 && isInWithBody(call, true)) return undefined;
  const owner = callerScope(call) ?? call.getSourceFile();
  const body = ts.isSourceFile(owner) ? owner : owner.body!;
  for (const name of declared) {
    const isCallers = callerDeclares(owner, call, name);
    if (isCallers && functions.has(name) && isHiddenBelow(call, name, owner)) return undefined;
    if (!isCallers && (name === "eval" || !(body === owner || isInFunctionBody(call, body)))) return undefined;
    places.set(name, isCallers ? "caller" : optional.add(body, name));
  }
  return places;
}

/**
 * `written` in place of `call`, with a place for the names that its evals give the function around it, which a text alone
 * leaves to its own caller; undefined where one has none.
 */
export function withGivenNames(
  call: ts.CallExpression,
  written: string,
  optional: OptionalVars | undefined,
): string | undefined {
  const given = givenToCaller(written);
  if (given.size === 0) return written;
  const owner = callerScope(call) ?? call.getSourceFile();
  if ([...given].some((name) => callerDeclares(owner, call, name) || isHiddenBelow(call, name, owner)))
    return undefined;
  if (ts.isSourceFile(owner)) return written;
  if (!optional || !isInFunctionBody(call, owner.body!)) return undefined;
  return optional.inBody(owner.body!, written);
}

/** What the text of `call` declares around it, and the places of the block functions that declare nothing there. */
function namesGivenTo(
  call: ts.CallExpression,
  site: EvalTextSite,
): DeclaredNames & { readonly places: Map<string, NamePlace> } {
  const places = new Map<string, NamePlace>();
  if (site.script.evalIsStrict) return { declared: new Set(), functions: new Set(), places };
  const { declared, functions } = declaredNames(site);
  // A top-level function past a lexical binding of its name is the error of `callerRejects`.
  for (const name of functions)
    if (collidesWithCallerLexical(call, site.direct, new Set([name]))) places.set(name, "lexical");
  return { declared: new Set([...declared].filter((name) => !places.has(name))), functions, places };
}

interface DeclaredNames {
  readonly declared: ReadonlySet<string>;
  readonly functions: ReadonlySet<string>;
}

/** The names that a sloppy text declares in its caller's variable environment, and those of them that are functions. */
export function declaredNames({ script: { sourceFile }, names }: EvalTextSite): DeclaredNames {
  const blockFunctions = annexBBlockFunctions(sourceFile)
    .filter(({ writesVar }) => writesVar)
    .map(({ declaration }) => declaration.name.text);
  return {
    declared: new Set([...names.varNames, ...blockFunctions]),
    functions: new Set([...blockFunctions, ...topLevelFunctionNames(sourceFile)]),
  };
}

/** A `var` keeps its value from one run of the text to the next: of a loop, or of a function that calls a global text. */
export const mayRunAgain = (call: ts.Node, owner: ts.Node): boolean =>
  ts.findAncestor(call, (node) =>
    node === owner ? "quit" : ts.isIterationStatement(node, false) || ts.isFunctionLike(node),
  ) !== undefined;

const topLevelFunctionNames = (file: ts.SourceFile): readonly string[] =>
  file.statements.flatMap((statement) => (ts.isFunctionDeclaration(statement) ? [statement.name!.text] : []));

/**
 * Whether the text's own code may create the global property `name` (`eval-declaration-edits.ts`): the realm's own
 * property may refuse the declaration, an inherited one the store that stands for it, and the test for either asks
 * built-ins.
 */
const mayCreateGlobal = (script: ts.SourceFile, name: string): boolean =>
  !realmGlobalMayHold(name) &&
  !definesOnObjectPrototype(script, name) &&
  !["hasOwnProperty", "propertyIsEnumerable", "__lookupGetter__", "__lookupSetter__", "call"].some((asked) =>
    sourceWritesMemberNamed(script, asked),
  );

/** The global object has its own property `name` whenever the text runs, so that a `var` declares nothing (§9.1.1.4.17). */
const realmKeeps = (script: ts.SourceFile, name: string): boolean =>
  isProvidedGlobalName(name) && realmGlobalMayHold(name) && !sourceWritesMemberNamed(script, name);

/**
 * Whether the function or script `owner` runs `call` once, before all of its code that names `name`: `call` is in a
 * statement of the body itself, outside every operand that may not run, and the name stands only after it, in no
 * hoisted function. `skips` passes over a node whose code never runs.
 */
export function namedOnlyAfter(
  owner: ts.Node,
  call: ts.CallExpression,
  name: string,
  skips?: (node: ts.Node) => boolean,
): boolean {
  if (!statementRunningOnce(owner, call)) return false;
  const early = (node: ts.Node, hoisted: boolean): boolean => {
    if (node === call || skips?.(node)) return false;
    if (hoisted || node.pos < call.end) {
      if (ts.isIdentifier(node) && node.text === name) return !isHiddenBelow(node, name, owner);
      if (codeMayName(node, name, owner)) return true;
    }
    return ts.forEachChild(node, (child) => early(child, hoisted || ts.isFunctionDeclaration(node))) === true;
  };
  return ts.forEachChild(owner, (child) => early(child, false)) !== true;
}

/**
 * Whether `eval` means the global one in all of `owner` until its statement of `call` runs: no other text spells the
 * name, so none declares another `eval` around `owner` or in it.
 */
function isGlobalEvalUntil(owner: ts.Node, call: ts.CallExpression): boolean {
  const namesEval = (node: ts.Node): boolean =>
    node !== call && (textMayName(heldString(node) ?? "", "eval") || ts.forEachChild(node, namesEval) === true);
  return !!statementRunningOnce(owner, call) && !deletesName(owner, "eval") && !namesEval(owner.getSourceFile());
}

/** The statement of the script or function body `owner` itself that runs `call`, whatever else happens in it. */
export function statementRunningOnce(owner: ts.Node, call: ts.CallExpression): ts.Statement | undefined {
  let node: ts.Node = call;
  for (; !ts.isStatement(node); node = node.parent)
    if (ts.isConditionalExpression(node) || isShortCircuit(node) || ts.isFunctionLike(node)) return undefined;
  if (!(ts.isExpressionStatement(node) || ts.isVariableStatement(node))) return undefined;
  const body = ts.isSourceFile(owner) ? owner : (owner as ts.FunctionLikeDeclaration).body;
  return node.parent === body ? node : undefined;
}

/**
 * Whether `name` means nothing until `call` runs: no code beside means a global of it, and the function `owner`, which
 * runs the call once, only reads it in statements before that of the call. `typeof` of such a name does not throw, a
 * store makes a global, and a function made before the call may read the name after it.
 */
function isUnresolvableBefore(owner: ts.Node, call: ts.CallExpression, name: string): boolean {
  const statement = statementRunningOnce(owner, call);
  const script = owner.getSourceFile();
  if (!statement || realmGlobalMayHold(name) || definesOnObjectPrototype(script, name)) return false;
  if (namesOutside(script, owner, name)) return false;
  const doesMore = (node: ts.Node): boolean => {
    if (node === call) return false;
    if (identifierWritesOf(node).some(({ target }) => target.text === name) || codeMayName(node, name, script))
      return true;
    if (ts.isIdentifier(node) && node.text === name && !isNonReferenceName(node)) {
      const maker = ts.findAncestor(node, ts.isFunctionLike)!;
      if (maker !== owner && (maker.pos < call.pos || ts.isFunctionDeclaration(maker))) return true;
      if (node.pos >= statement.pos && node.pos < call.pos) return true;
    }
    const operand =
      (ts.isTypeOfExpression(node) || ts.isDeleteExpression(node)) && skipOuterExpressions(node.expression);
    return (operand && ts.isIdentifier(operand)) || ts.forEachChild(node, doesMore) === true;
  };
  return !doesMore(owner);
}

const isShortCircuit = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node) &&
  [
    ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.QuestionQuestionToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
  ].includes(node.operatorToken.kind);

const textMayDelete = (text: string, name: string): boolean => /\bdelete\b/.test(text) && spellsIt(text, name);

/** `delete name`, or an eval that may run it: an eval's own `var` is deletable, no other binding is. */
function deletesName(node: ts.Node, name: string): boolean {
  if (ts.isCallExpression(node) && isDirectEval(node) && runTexts(node).some((text) => textMayDelete(text, name)))
    return true;
  const operand = ts.isDeleteExpression(node) ? skipOuterExpressions(node.expression) : undefined;
  if (operand && ts.isIdentifier(operand)) return name === operand.text;
  return ts.forEachChild(node, (child) => deletesName(child, name)) === true;
}

/**
 * Whether code of the function or script around `call`, another one of the texts seen to reach it included, may mean the
 * `name` that not every one of those declares: which of them ran says what the name means there.
 */
export function dependsOnText(call: ts.CallExpression, name: string): boolean {
  const owner = ts.findAncestor(call, opensVarScope) ?? call.getSourceFile();
  const texts = runTexts(call);
  if (texts.length > 0 && texts.every((text) => declaresIt(call, text, name))) return false;
  return !declaresFirst(call, name) || namesOutside(owner, call, name, declaresFirst);
}

/** Whether `call` with `text` gives its caller a `name`. */
function declaresIt(call: ts.CallExpression, text: string, name: string): boolean {
  const site = evalTextSite(call, isDirectEval(call), text);
  return site !== undefined && !site.script.evalIsStrict && !site.mayThrow && declaredNames(site).declared.has(name);
}

/** Whether every text of the direct eval `call` that names `name` declares it, so that none sees another binding. */
function declaresFirst(call: ts.CallExpression, name: string): boolean {
  const texts = isDirectEval(call) ? runTexts(call) : [];
  return texts.length > 0 && texts.every((text) => !textNames(call, text, name) || declaresIt(call, text, name));
}

/** Whether code of the variable scope `owner` outside its part `call` may mean a binding `name` of that scope. */
function namesOutside(
  owner: ts.Node,
  call: ts.Node,
  name: string,
  isPassedOver: (call: ts.CallExpression, name: string) => boolean = onlyDeclares,
): boolean {
  const skips = (node: ts.Node) => node === call || (ts.isCallExpression(node) && isPassedOver(node, name));
  // The functions of the body hide what an eval in a parameter declares.
  const inParameter = ts.findAncestor(call, (node) => ts.isParameter(node) && node.parent === owner);
  const isHidden = inParameter ? nameBoundBelow : isHiddenBelow;
  return ts.forEachChild(owner, (child) => findUse(child, owner, name, skips, isHidden)) !== undefined;
}

/**
 * Whether the literal eval `call` names `name` only in declarations of its text that `isAllowed` (by default, those
 * without a value).
 */
function onlyDeclares(call: ts.CallExpression, name: string, isAllowed = isBareDeclaration): boolean {
  const site = literalEvalSite(call);
  const uses = (node: ts.Node): boolean =>
    (isNamed(node, name) && !isAllowed(node.parent)) ||
    codeMayName(node, name, node.getSourceFile()) ||
    ts.forEachChild(node, uses) === true;
  return site !== undefined && !isNamed(call.expression, name) && !uses(site.script.sourceFile);
}

const isNamed = (node: ts.Node, name: string): boolean => ts.isIdentifier(node) && node.text === name;

/** `x` in `var x;`. */
const isBareDeclaration = (node: ts.Node): boolean =>
  ts.isVariableDeclaration(node) && !node.initializer && ts.isVariableStatement(node.parent.parent);

/** Whether `call`, an eval in global code, is written without the name `name`: each store into it is one into the property. */
export const makesPropertyOnly = (call: ts.CallExpression, name: string): boolean =>
  onlyDeclares(call, name, (node) => ts.isFunctionDeclaration(node) || isBareDeclaration(node));

/** Whether the caller's variable environment binds `name` before the call. */
function callerDeclares(owner: ts.Node, call: ts.CallExpression, name: string): boolean {
  if (!ts.isSourceFile(owner)) {
    let child: ts.Node = call;
    while (child.parent !== owner) child = child.parent;
    if (opensVarScope(owner) && owner.body === child && bindsInListAlone(owner, name)) return false;
    const ownArguments =
      name === "arguments" && opensVarScope(owner) && !ts.isArrowFunction(owner) && owner.body === child;
    return (
      ownArguments ||
      functionBodyBinds(owner, child, name) ||
      (ts.isBlock(child) && child.statements.some((statement) => declaresFunction(statement, name)))
    );
  }
  return owner.statements.some(
    (statement) =>
      declaresFunction(statement, name) ||
      (ts.isVariableStatement(statement) &&
        !(statement.declarationList.flags & ts.NodeFlags.BlockScoped) &&
        statement.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)),
  );
}

const declaresFunction = (statement: ts.Statement, name: string): boolean =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === name;
