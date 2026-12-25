// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What an eval text and the names in it mean at the place of its call. */
import { globalEvalCallee } from "../../eval-call-shape.js";
import { identifierWritesOf } from "../../shared/binding-writes.js";
import { isInitializerCode } from "../../shared/class-syntax.js";
import { containsArguments } from "../../shared/identifier-positions.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import {
  collectPatternBindingNames,
  isInitializedAt,
  lexicalVariableDeclarationOf,
  namesBeforeScript,
} from "../analysis/ast-scope.js";
import { precedingStringBinding } from "../analysis/first-evaluation.js";
import { heldString, textMayName } from "./eval-name-places.js";
import type { EvalTextSite } from "./literal-eval-site.js";

/** What the caller's place gives another meaning: `await` and `yield`, or a further direct eval of the text's scopes. */
export const hasOtherMeaningInCaller = (node: ts.Node): boolean =>
  (ts.isIdentifier(node) && /^(?:await|yield)$/.test(node.text)) ||
  (ts.isCallExpression(node) && globalEvalCallee(node)?.direct === true) ||
  ((ts.isYieldExpression(node) || (ts.isForOfStatement(node) && !!node.awaitModifier)) &&
    !ts.findAncestor(node, ts.isFunctionLike)) ||
  ts.forEachChild(node, hasOtherMeaningInCaller) === true;

/** Whether code of `node` suspends the function around it, which it cannot do from a function in between. */
export const suspendsCaller = (node: ts.Node): boolean =>
  ts.isYieldExpression(node) ||
  ts.isAwaitExpression(node) ||
  (!ts.isFunctionLike(node) && ts.forEachChild(node, suspendsCaller) === true);

/** The body of the function whose variable environment holds the call; undefined at script level. */
export const callerBody = (call: ts.Node): ts.Node | undefined => ts.findAncestor(call, opensVarScope)?.body;

/** A default value reads its own parameter, and those after it, in their TDZ: no such read has a lowering. */
export function namesLaterParameter(call: ts.Node, text: string): boolean {
  const parameter = ts.findAncestor(call, ts.isParameter);
  if (!parameter) return false;
  const { parameters } = parameter.parent;
  return parameters
    .slice(parameters.indexOf(parameter))
    .some(({ name }) => [...collectPatternBindingNames(name)].some((bound) => textMayName(text, bound)));
}

/** Whether `call` runs in a function, whose `this` and `arguments` differ from the script's: a class initializer is one. */
export const runsInFunction = (call: ts.Node): boolean =>
  callerBody(call) !== undefined || ts.findAncestor(call, isInitializerCode) !== undefined;

/** The string `name` holds at `call`: of a `let` or `const` nothing stores into, or of a script's first `var`s. */
export function heldText(name: ts.Identifier, call: ts.CallExpression): string | undefined {
  const declaration = lexicalVariableDeclarationOf(name);
  if (!declaration) return precedingStringBinding(name, call);
  if (!isInitializedAt(declaration, name) || mayStoreInto(name.getSourceFile(), name.text)) return undefined;
  return declaration.initializer && constantStringValue(declaration.initializer);
}

/** Whether code under `node`, a string it may run as code included, may store into a variable `name`. */
function mayStoreInto(node: ts.Node, name: string): boolean {
  const text = heldString(node);
  if (text !== undefined) return textMayName(text, name);
  if (identifierWritesOf(node).some(({ target }) => target.text === name)) return true;
  return ts.forEachChild(node, (child) => mayStoreInto(child, name)) === true;
}

/** An indirect eval's text reads and binds in the global scope with the global `this`: no binding at the call differs. */
export function bindsTheSameAtCall(
  call: ts.CallExpression,
  { script }: EvalTextSite,
  fresh: ReadonlyMap<ts.Node, ReadonlySet<string>>,
): boolean {
  if (ts.isExternalModule(call.getSourceFile())) return false;
  const between = new Set(namesBeforeScript(call));
  const inFunction = runsInFunction(call);
  if (inFunction && containsArguments(script.sourceFile)) return false;
  for (let body = callerBody(call); body; body = callerBody(body.parent.parent)) {
    for (const name of fresh.get(body) ?? []) between.add(name);
  }
  const differs = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && between.has(node.text)) ||
    (inFunction && node.kind === ts.SyntaxKind.ThisKeyword) ||
    ts.forEachChild(node, differs) === true;
  return !differs(script.sourceFile);
}
