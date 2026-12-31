// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What an eval text and the names in it mean at the place of its call. */
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { opensVarScope, parametersOf, type VarScope } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import { collectBodyLocals, collectPatternBindingNames, namesBeforeGlobal } from "../analysis/ast-scope.js";
import { suspends } from "../analysis/loop-counter.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import type { EvalRewrite } from "./eval-rewrite.js";
import type { EvalTextSite } from "./literal-eval-site.js";
import { textMayName } from "./run-texts.js";

/**
 * What the caller's place gives another meaning: `await` and `yield`, which are names where nothing around `call`
 * suspends, or a further direct eval of the text's scopes.
 */
export const hasOtherMeaningInCaller = (node: ts.Node, call?: ts.CallExpression): boolean =>
  (ts.isIdentifier(node) && /^(?:await|yield)$/.test(node.text) && (!call || suspendsAround(call))) ||
  isDirectEvalCall(node) ||
  ((ts.isYieldExpression(node) || (ts.isForOfStatement(node) && !!node.awaitModifier)) &&
    !ts.findAncestor(node, ts.isFunctionLike)) ||
  ts.forEachChild(node, (child) => hasOtherMeaningInCaller(child, call)) === true;

/** Whether a call under `node` is a direct eval, one that no code stands for. */
export const holdsDirectEval = (node: ts.Node): boolean =>
  isDirectEvalCall(node) || ts.forEachChild(node, holdsDirectEval) === true;

/** Whether `await` or `yield` is a keyword at `call`: in a module, a static block, or a function that suspends. */
const suspendsAround = (call: ts.CallExpression): boolean =>
  ts.isExternalModule(call.getSourceFile()) ||
  ts.findAncestor(
    call,
    (node) =>
      ts.isClassStaticBlockDeclaration(node) ||
      (ts.isFunctionLike(node) && suspends(node as ts.FunctionLikeDeclaration)),
  ) !== undefined;

/** Whether code of `node` suspends the function around it, which it cannot do from a function in between. */
export const suspendsCaller = (node: ts.Node): boolean =>
  ts.isYieldExpression(node) ||
  ts.isAwaitExpression(node) ||
  (!ts.isFunctionLike(node) && ts.forEachChild(node, suspendsCaller) === true);

/** The function or static block whose variable environment holds the call; undefined at script level. */
export const callerScope = (call: ts.Node): VarScope | undefined => ts.findAncestor(call, opensVarScope);

/** The body of {@link callerScope}. */
export const callerBody = (call: ts.Node): ts.Node | undefined => callerScope(call)?.body;

/**
 * Whether the parameter list of `fn` alone binds `name`, or its `arguments`, in an environment around that of the body's
 * `var`s: a list with expressions has one (§10.2.11 step 28), and a `var` that an eval makes in the body is a new binding.
 */
export function bindsInListAlone(fn: VarScope, name: string): boolean {
  const parameters = parametersOf(fn);
  const hasCode = (node: ts.Node): boolean =>
    ts.isComputedPropertyName(node) ||
    ((ts.isParameter(node) || ts.isBindingElement(node)) && node.initializer !== undefined) ||
    ts.forEachChild(node, hasCode) === true;
  const inList =
    (name === "arguments" && !ts.isArrowFunction(fn)) ||
    parameters.some((parameter) => [...collectPatternBindingNames(parameter.name)].includes(name));
  if (!inList || !parameters.some(hasCode)) return false;
  const inBody = new Set<string>();
  collectBodyLocals(fn, inBody, opensVarScope);
  return !inBody.has(name);
}

/** A default value reads its own parameter, and those after it, in their TDZ: no such read has a lowering. */
export function namesLaterParameter(call: ts.Node, text: string): boolean {
  const parameter = ts.findAncestor(call, ts.isParameter);
  if (!parameter) return false;
  const { parameters } = parameter.parent;
  return parameters
    .slice(parameters.indexOf(parameter))
    .some(({ name }) => [...collectPatternBindingNames(name)].some((bound) => textMayName(text, bound)));
}

/**
 * An indirect eval's text reads and binds in the global scope with the global `this`: no binding at the call differs.
 * What it declares itself would be the module's in a module.
 */
export function bindsTheSameAtCall(
  call: ts.CallExpression,
  { script, names }: EvalTextSite,
  { fresh, optional }: Pick<EvalRewrite, "fresh" | "optional">,
): boolean {
  const inModule = ts.isExternalModule(call.getSourceFile());
  if (isInWithBody(call, true) || (inModule && names.varNames.size + names.blockFunctionNames.size > 0)) return false;
  const between = new Set(namesBeforeGlobal(call));
  // A field's initializer runs as a method, whose code may not name `arguments`.
  const inMethod = callerBody(call) || ts.findAncestor(call, ts.isPropertyDeclaration);
  if (inMethod) between.add("arguments");
  for (let body = callerBody(call); body; body = callerBody(body.parent.parent)) {
    for (const name of [...(fresh.get(body) ?? []), ...(optional?.namesOf(body) ?? [])]) between.add(name);
  }
  const differs = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && between.has(node.text)) ||
    ((inMethod || inModule) && node.kind === ts.SyntaxKind.ThisKeyword) ||
    ts.forEachChild(node, differs) === true;
  return !differs(script.sourceFile);
}
