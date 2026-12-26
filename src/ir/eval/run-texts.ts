// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The texts that a call of `eval` may run, and the names that they, and the code around them, may mean. */
import { globalEvalCallee } from "../../eval-call-shape.js";
import { identifierWritesOf, isDeclaredLocalName, isNonReferenceName } from "../../shared/binding-writes.js";
import { DYNAMIC_CODE_NAMES } from "../../shared/intrinsic-prototype-writes.js";
import { constantStringValue, constantTexts } from "../../shared/literal-string-value.js";
import { ts } from "../../ts-api.js";
import { bindsBelow, isInitializedAt, lexicalVariableDeclarationOf } from "../analysis/ast-scope.js";
import { precedingStringBinding } from "../analysis/first-evaluation.js";
import { GLOBAL_ALIASES } from "../realm/name-writes.js";
import { type EvalTextSite, evalTextSite, rejectsEvalSite } from "./literal-eval-site.js";
import { partlyKnownTexts } from "./partly-known-text.js";
import { reachedTexts } from "./reached-texts.js";

/**
 * The texts that the call `call` of `eval` may run: the one text its argument is, or each that was seen to reach it and
 * those made of the strings in it. Any other string ends the program (`checkedArgument`).
 */
export function runTexts(call: ts.CallExpression): readonly string[] {
  let texts = byCall.get(call);
  if (!texts) byCall.set(call, (texts = textsOf(call)));
  return texts;
}

const byCall = new WeakMap<ts.CallExpression, readonly string[]>();

function textsOf(call: ts.CallExpression): readonly string[] {
  const [source] = call.arguments;
  if (!source) return [];
  const constant = constantTexts(call.arguments)?.[0] ?? heldTextOf(source, call);
  if (constant !== undefined) return [constant];
  return [...reachedTexts(call).texts.map(([text]) => text!), ...partlyKnownTexts(source)];
}

/** The constant text that `source` is at `call`, with the variables whose strings are known. */
export const heldTextOf = (source: ts.Expression, call: ts.CallExpression): string | undefined =>
  constantStringValue(source, (node) => (ts.isIdentifier(node) ? heldText(node, call) : undefined));

/** The string `name` holds at `call`: of a `let` or `const` nothing stores into, or of a script's first `var`s. */
function heldText(name: ts.Identifier, call: ts.CallExpression): string | undefined {
  const declaration = lexicalVariableDeclarationOf(name);
  if (!declaration) return precedingStringBinding(name, call);
  if (!isInitializedAt(declaration, name) || mayStoreInto(name.getSourceFile(), name.text)) return undefined;
  return declaration.initializer && constantStringValue(declaration.initializer);
}

/** Whether code of `file`, a string it may run as code included, may store into a variable `name`. */
const mayStoreInto = (file: ts.SourceFile, name: string): boolean =>
  storesOf(file).names.has(name) || stringsMayName(file, name);

/** Whether a string of `file`, which it may run as code, may name `name`. */
export const stringsMayName = (file: ts.SourceFile, name: string): boolean =>
  storesOf(file).strings.some((text) => textMayName(text, name));

function storesOf(file: ts.SourceFile): Stores {
  let stores = byFile.get(file);
  if (!stores) byFile.set(file, (stores = storesIn(file)));
  return stores;
}

/** The names that code of a file stores into, and its strings. */
interface Stores {
  readonly names: ReadonlySet<string>;
  readonly strings: readonly string[];
}

const byFile = new WeakMap<ts.SourceFile, Stores>();

function storesIn(file: ts.SourceFile): Stores {
  const names = new Set<string>();
  const strings = new Set<string>();
  const visit = (node: ts.Node): void => {
    const text = heldString(node);
    if (text !== undefined) return void strings.add(text);
    for (const { target } of identifierWritesOf(node)) names.add(target.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { names, strings: [...strings] };
}

/** A global `var` is a property of the receiver a global text reads. */
export const readsReceiver = (node: ts.Node): boolean =>
  node.kind === ts.SyntaxKind.ThisKeyword ||
  (ts.isIdentifier(node) && GLOBAL_ALIASES.has(node.text)) ||
  ts.forEachChild(node, readsReceiver) === true;

/** Whether code of `text` may name `name`: it spells the word, or has an escape that may. */
export const textMayName = (text: string, name: string): boolean =>
  text.includes("\\u") || new RegExp(`(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])`).test(text);

/** The text `node` holds as a string, whole: `"a" + "b"` is `ab`. */
export const heldString = (node: ts.Node): string | undefined =>
  ts.isTemplateLiteralToken(node) ? node.text : ts.isExpression(node) ? constantStringValue(node) : undefined;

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
    if (codeMayName(node, name, owner)) return true;
    return ts.isStringLiteralLike(node) && readsReceiver(node.parent) && textMayName(node.text, name);
  };
  if (skips(node)) return undefined;
  return isUse() ? node : ts.forEachChild(node, (child) => findUse(child, owner, name, skips));
}

/**
 * Whether `node` runs a text that may name a binding `name` of the variable scope `owner`: a direct eval, which alone
 * sees one of a function, or for one of the script any string that may run as code.
 */
export function codeMayName(node: ts.Node, name: string, owner: ts.Node): boolean {
  if (ts.isCallExpression(node) && isDirectEval(node) && runTexts(node).some((text) => textNames(node, text, name)))
    return true;
  const text = ts.isSourceFile(owner) ? heldString(node) : undefined;
  return text !== undefined && spellsIt(text, name) && runsAsCode(node);
}

export const isDirectEval = (call: ts.CallExpression): boolean => globalEvalCallee(call)?.direct === true;

/** A text with an eval of its own may put the name together. */
export const spellsIt = (text: string, name: string): boolean =>
  [name, "eval"].some((spelled) => textMayName(text, spelled));

/** Whether the direct eval `call` of `text` runs code that names a `name` which no scope inside the text binds. */
export function textNames(call: ts.CallExpression, text: string, name: string): boolean {
  if (!spellsIt(text, name)) return false;
  const site = evalTextSite(call, true, text);
  if (!site) return true;
  const { sourceFile } = site.script;
  return !rejectsEvalSite(call, site) && findUse(sourceFile, sourceFile, name, () => false) !== undefined;
}

/** Whether the code of `text` names `name` nowhere but where `isDeclaration` says it declares it. */
export function namesOnlyInDeclarations(
  text: ts.SourceFile,
  name: string,
  isDeclaration: (node: ts.Identifier) => boolean,
): boolean {
  const uses = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name && !isDeclaration(node)) || ts.forEachChild(node, uses) === true;
  return !uses(text);
}

/** `x` in `var x;`. */
export const isBareDeclaration = ({ parent }: ts.Identifier): boolean =>
  ts.isVariableDeclaration(parent) && !parent.initializer && ts.isVariableStatement(parent.parent.parent);

/** `x` in `var x;` or `function x() {}`: a declaration whose name no code of the text reads or stores into. */
const declaresWithoutUse = (node: ts.Identifier): boolean =>
  isBareDeclaration(node) || (ts.isFunctionDeclaration(node.parent) && node.parent.name === node);

/** Whether the text of `site` names `name` only in such declarations, and runs no eval of its own that may name it. */
export const declaresOnly = (site: EvalTextSite | undefined, name: string): boolean =>
  site !== undefined &&
  !textMayName(site.text, "eval") &&
  namesOnlyInDeclarations(site.script.sourceFile, name, declaresWithoutUse);

/**
 * The string may be the text, or a part of it, of a call of `eval`, `Function` or the test host's `evalScript`: in one,
 * or held by a variable.
 */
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
