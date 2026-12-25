// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where the names live that a literal eval text declares in its caller's variable environment (§19.2.1.3). */
import { globalEvalCallee } from "../../eval-call-shape.js";
import { ts } from "../../ts-api.js";
import { bindsBelow, functionBodyBinds, nameBoundBelow } from "../analysis/ast-scope.js";
import { annexBBlockFunctions } from "../../shared/annexb-block-functions.js";
import { isDeclaredLocalName, isNonReferenceName, skipOuterExpressions } from "../../shared/binding-writes.js";
import { DYNAMIC_CODE_NAMES, sourceWritesMemberNamed } from "../../shared/intrinsic-prototype-writes.js";
import { constantStringValue, constantTexts } from "../../shared/literal-string-value.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { realmGlobalMayHold } from "../program/builtin-prototype-keys.js";
import { GLOBAL_ALIASES } from "../realm/name-writes.js";
import { type EvalTextSite, literalEvalSite } from "./literal-eval-site.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/**
 * - `caller`: the binding the caller's function or script declares already;
 * - `fresh`: a `var` the caller gets, which nothing outside the text names, or only code after the call;
 * - `global`: a property the text creates on the global object.
 */
export type NamePlace = "caller" | "fresh" | "global";

/** Every name that lives outside the text. Any other one only the text can mean, in one run of it. */
export type NamePlaces = ReadonlyMap<string, NamePlace>;

/**
 * Undefined where a name has no such place. `freshBefore`: what earlier evals of the caller declared so.
 * `observesGlobalObject`: code may see a global the source does not spell. `atScript`: the text runs in a function of
 * the script's own level, where no binding around the call hides a global one.
 */
export function placeNames(
  call: ts.CallExpression,
  site: EvalTextSite,
  freshBefore: ReadonlySet<string>,
  observesGlobalObject: boolean,
  atScript: boolean,
): NamePlaces | undefined {
  const { script, direct } = site;
  const places = new Map<string, NamePlace>();
  if (script.evalIsStrict) return places;
  const { declared, functions } = declaredNames(site);
  if (declared.size > 0 && deletesName(script.sourceFile)) return undefined;
  const owner = (direct && ts.findAncestor(call, opensVarScope)) || call.getSourceFile();
  const isGlobal = ts.isSourceFile(owner);
  const everyGlobalSeen = isGlobal && (observesGlobalObject || readsReceiver(script.sourceFile));
  const runsAgain = mayRunAgain(call, owner);
  for (const name of declared) {
    if (name.startsWith(WRITTEN_NAME_PREFIX)) {
      places.set(name, "caller");
      continue;
    }
    // A function is stored into the variable environment, past a binding in between that the name means at the call.
    const isHidden = !atScript && nameBoundBelow(call, name, owner);
    if (isHidden && functions.has(name)) return undefined;
    const isCallers = freshBefore.has(name) || callerDeclares(owner, call, name);
    if (isGlobal && !isCallers && !mayCreateGlobal(owner, name)) return undefined;
    const isSeen = everyGlobalSeen || namesOutside(owner, call, name);
    if (!isSeen && !isHidden && !runsAgain) continue;
    const place = isCallers
      ? "caller"
      : isGlobal
        ? !isHidden && "global"
        : (!isSeen || (namedOnlyAfter(owner, call, name) && !deletesName(owner))) && "fresh";
    if (!place) return undefined;
    places.set(name, place);
  }
  return places;
}

/** The names that a sloppy text declares in its caller's variable environment, and those of them that are functions. */
export function declaredNames({ script: { sourceFile }, names }: EvalTextSite): {
  readonly declared: ReadonlySet<string>;
  readonly functions: ReadonlySet<string>;
} {
  const blockNames = annexBBlockFunctions(sourceFile)
    .filter(({ writesVar }) => writesVar)
    .map(({ declaration }) => declaration.name.text);
  return {
    declared: new Set([...names.varNames, ...blockNames]),
    functions: new Set([...blockNames, ...topLevelFunctionNames(sourceFile)]),
  };
}

/** A `var` keeps its value from one run of the text to the next: of a loop, or of a function that calls a global text. */
const mayRunAgain = (call: ts.Node, owner: ts.Node): boolean =>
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
  !["hasOwnProperty", "propertyIsEnumerable", "call"].some((asked) => sourceWritesMemberNamed(script, asked));

/**
 * Whether the function or script `owner` runs `call` once, before all of its code that names `name`: `call` is in a
 * statement of the body itself, outside every operand that may not run, and the name stands only after it, in no
 * hoisted function.
 */
export function namedOnlyAfter(owner: ts.Node, call: ts.CallExpression, name: string): boolean {
  let statement: ts.Node = call;
  for (; !ts.isStatement(statement); statement = statement.parent)
    if (ts.isConditionalExpression(statement) || isShortCircuit(statement) || ts.isFunctionLike(statement))
      return false;
  if (!(ts.isExpressionStatement(statement) || ts.isVariableStatement(statement))) return false;
  if (statement.parent !== (ts.isSourceFile(owner) ? owner : (owner as ts.FunctionLikeDeclaration).body)) return false;
  const early = (node: ts.Node, hoisted: boolean): boolean => {
    if (node === call) return false;
    if (hoisted || node.pos < call.end) {
      if (ts.isIdentifier(node) && node.text === name) return !bindsBelow(node, owner);
      if (codeMayName(node, name)) return true;
    }
    return ts.forEachChild(node, (child) => early(child, hoisted || ts.isFunctionDeclaration(node))) === true;
  };
  return ts.forEachChild(owner, (child) => early(child, false)) !== true;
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

/** Whether code gives `Object.prototype` a property `name`: `Object.prototype.x`, or both as arguments of one call. */
function definesOnObjectPrototype(node: ts.Node, name: string): boolean {
  if (ts.isPropertyAccessExpression(node) && node.name.text === "prototype" && node.expression.getText() === "Object") {
    const { parent } = node;
    if (ts.isPropertyAccessExpression(parent) && parent.name.text === name) return true;
    if (ts.isCallExpression(parent) && parent.arguments.some((key) => ts.isStringLiteralLike(key) && key.text === name))
      return true;
  }
  return ts.forEachChild(node, (child) => definesOnObjectPrototype(child, name)) === true;
}

/** A global `var` is a property of the receiver a global text reads. */
const readsReceiver = (node: ts.Node): boolean =>
  node.kind === ts.SyntaxKind.ThisKeyword ||
  (ts.isIdentifier(node) && GLOBAL_ALIASES.has(node.text)) ||
  ts.forEachChild(node, readsReceiver) === true;

/** `delete x`: an eval's own `var` is deletable, no other binding is. */
const deletesName = (node: ts.Node): boolean =>
  (ts.isDeleteExpression(node) && ts.isIdentifier(skipOuterExpressions(node.expression))) ||
  ts.forEachChild(node, deletesName) === true;

/** Whether code of the variable scope `owner` outside `call` may mean a binding `name` of that scope. */
function namesOutside(owner: ts.Node, call: ts.Node, name: string): boolean {
  const skips = (node: ts.Node) => node === call || (ts.isCallExpression(node) && onlyDeclares(node, name));
  return ts.forEachChild(owner, (child) => findUse(child, owner, name, skips)) !== undefined;
}

/**
 * The first node under `node` that may mean a binding `name` of the variable scope `owner` and that `skips` does not
 * pass over: a reference or a declaration no scope inside `owner` binds, a member of the receiver, or a text it runs.
 */
export function findUse(
  node: ts.Node,
  owner: ts.Node,
  name: string,
  skips: (node: ts.Node) => boolean,
): ts.Node | undefined {
  const isUse = (): boolean => {
    if (ts.isIdentifier(node) && node.text === name) {
      if (isDeclaredLocalName(node) || !isNonReferenceName(node)) return !bindsBelow(node, owner);
      return ts.isPropertyAccessExpression(node.parent) && readsReceiver(node.parent.expression);
    }
    if (codeMayName(node, name)) return true;
    return ts.isStringLiteralLike(node) && readsReceiver(node.parent) && textMayName(node.text, name);
  };
  if (skips(node)) return undefined;
  return isUse() ? node : ts.forEachChild(node, (child) => findUse(child, owner, name, skips));
}

/** Whether code of `text` may name `name`: it spells the word, or has an escape that may. */
export const textMayName = (text: string, name: string): boolean =>
  text.includes("\\u") || new RegExp(`(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])`).test(text);

/** The text `node` holds as a string, whole: `"a" + "b"` is `ab`. */
export const heldString = (node: ts.Node): string | undefined =>
  ts.isTemplateLiteralToken(node) ? node.text : ts.isExpression(node) ? constantStringValue(node) : undefined;

/** Another literal eval that only declares a binding of its own of the name, and gives it no value. */
function onlyDeclares(call: ts.CallExpression, name: string): boolean {
  const site = literalEvalSite(call);
  if (!site?.names.varNames.has(name)) return false;
  const uses = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name && !isBareDeclaration(node.parent)) ||
    ts.forEachChild(node, uses) === true;
  return !uses(site.script.sourceFile);
}

/** `x` in `var x;`. */
const isBareDeclaration = (node: ts.Node): boolean =>
  ts.isVariableDeclaration(node) && !node.initializer && ts.isVariableStatement(node.parent.parent);

/**
 * Whether `node` is a string that names `name` and may run as code, or a direct eval of a text that is not spelled in
 * the call or in such a string.
 */
export function codeMayName(node: ts.Node, name: string): boolean {
  if (ts.isCallExpression(node) && globalEvalCallee(node)?.direct) return constantTexts(node.arguments) === undefined;
  const text = heldString(node);
  return text !== undefined && [name, "eval"].some((spelled) => textMayName(text, spelled)) && runsAsCode(node);
}

/** The string may be the text, or a part of it, of a call of `eval`, `Function` or the test host's `evalScript`: in one, or held by a variable. */
const runsAsCode = (node: ts.Node): boolean =>
  ts.findAncestor(
    node,
    (ancestor) =>
      ts.isVariableDeclaration(ancestor) ||
      ((ts.isCallExpression(ancestor) || ts.isNewExpression(ancestor)) && namesDynamicCode(ancestor.expression)),
  ) !== undefined;

export const namesDynamicCode = (node: ts.Node): boolean =>
  (ts.isIdentifier(node) && (DYNAMIC_CODE_NAMES.has(node.text) || node.text === "evalScript")) ||
  ts.forEachChild(node, namesDynamicCode) === true;

/** Whether the caller's variable environment binds `name` before the call. */
function callerDeclares(owner: ts.Node, call: ts.CallExpression, name: string): boolean {
  if (!ts.isSourceFile(owner)) {
    let child: ts.Node = call;
    while (child.parent !== owner) child = child.parent;
    const ownArguments =
      name === "arguments" && opensVarScope(owner) && !ts.isArrowFunction(owner) && owner.body === child;
    return ownArguments || functionBodyBinds(owner, child, name);
  }
  return owner.statements.some(
    (statement) =>
      (ts.isFunctionDeclaration(statement) && statement.name?.text === name) ||
      (ts.isVariableStatement(statement) &&
        !(statement.declarationList.flags & ts.NodeFlags.BlockScoped) &&
        statement.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)),
  );
}
