// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the text of a dynamic function may do outside the function's own scopes. */
import { identifierWritesOf, isStoreOnlyTarget, outermostParenthesized } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { ts } from "../../ts-api.js";
import { resolvesBelowScript } from "../analysis/ast-scope.js";
import { isGuardedCallee } from "./guarded-eval-call.js";
import { excludedGlobalKey } from "../realm/script-var-properties.js";

/** Whether a store into a global name makes, or replaces, a plain property of the global object. */
export type StoresProperty = (name: string) => boolean;

/** No store into a global name is known to be one of a property. */
export const storesNone: StoresProperty = () => false;

/** {@link StoresProperty} beside the program's one script `file`: what no declaration of it binds, and `eval`. */
export function propertiesBeside(file: ts.SourceFile): StoresProperty {
  const bound = new Set([
    ...scriptGlobalDeclarations(file).names,
    ...scriptGlobalLexicalNames(file).map(({ text }) => text),
  ]);
  return (name) => !bound.has(name) && (name === "eval" || !excludedGlobalKey(name));
}

/** Whether the function hands `name`'s value to its caller, and does nothing else with it. */
const isReturned = (name: ts.Identifier): boolean => ts.isReturnStatement(outermostParenthesized(name).parent);

/** Whether `name` is what a parameter or a variable declaration binds. */
const namesOwnBinding = (name: ts.Identifier): boolean =>
  (ts.isParameter(name.parent) || ts.isVariableDeclaration(name.parent)) && name.parent.name === name;

/**
 * (#8141) `bindsOrEvaluates` for a dynamic function's own declaration, whose bindings are its own: it reads `eval`, or
 * stores into a global (`resolvesBelowScript`) other than one that `storesProperty` allows (#9143).
 */
export function leavesOwnScope(node: ts.Node, storesProperty: StoresProperty): boolean {
  // A sloppy parameter or variable named eval cannot evaluate code. The separate early-error check rejects strict ones.
  // Any reference but a plain store, the callee of a written eval and (#9735) a returned value may evaluate.
  if (ts.isIdentifier(node) && node.text === "eval" && !namesOwnBinding(node))
    return !isGuardedCallee(node) && !isReturned(node) && !(isStoreOnlyTarget(node) && storesProperty("eval"));
  if (identifierWritesOf(node).some(({ target }) => !resolvesBelowScript(target) && !storesProperty(target.text)))
    return true;
  return ts.forEachChild(node, (child) => leavesOwnScope(child, storesProperty)) === true;
}
