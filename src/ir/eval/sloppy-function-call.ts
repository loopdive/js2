// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A sloppy text that an indirect eval runs for a strict caller, whose code cannot hold it: a call of the function that
 * the built-in `Function` makes of the text at the script's start, before code can replace it. Both run in the global
 * scope with the global object as `this`. A function has an `arguments` of its own, so the stores into a global of that
 * name are written as stores into the property.
 */
import { isNonReferenceName, isPlainAssignmentTarget, outermostParenthesized } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import type { TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { resolvesBelowScript } from "../analysis/ast-scope.js";
import { callMadeAtScriptStart, type EvalRewrite } from "./eval-rewrite.js";
import { hasFunctionText } from "./function-site-texts.js";
import { propertiesBeside } from "./function-text-scope.js";
import type { EvalTextSite } from "./literal-eval-site.js";
import { storedByScript } from "./script-stores.js";

/**
 * The call; undefined where the script's own `Function` hides the built-in from its start, or where the program cannot
 * hold the function.
 */
export function sloppyFunctionCall(script: ts.SourceFile, rewrite: EvalRewrite, body: string): string | undefined {
  const text = storedByScript(script, rewrite.atScript, body);
  if (hidesGlobal(script, "Function") || !hasFunctionText([text], propertiesBeside(script))) return undefined;
  return callMadeAtScriptStart(rewrite, `Function(${JSON.stringify(text)})`);
}

/** Whether a declaration of `script` stands for the built-in global `name` from the script's start. */
export const hidesGlobal = (script: ts.SourceFile, name: string): boolean =>
  scriptGlobalDeclarations(script).names.includes(name) || bindsLexically(script, name);

/**
 * `this.arguments = v` for each `arguments = v` of the text that means the global. Undefined where it uses that global
 * otherwise, or in a place where the member would not do: a function's text, a `with`, or the name of a new function.
 */
export function globalArgumentsStores(call: ts.CallExpression, { script }: EvalTextSite): TextEdit[] | undefined {
  const { sourceFile } = script;
  const uses = argumentsOfGlobalScope(sourceFile);
  if (uses.length === 0) return [];
  if (bindsLexically(sourceFile, "arguments") || bindsLexically(call.getSourceFile(), "arguments")) return undefined;
  if (!uses.every(isMemberStore)) return undefined;
  return uses.map((use) => ({ pos: use.getStart(sourceFile), end: use.end, text: "this.arguments" }));
}

const bindsLexically = (file: ts.SourceFile, name: string): boolean =>
  scriptGlobalLexicalNames(file).some(({ text }) => text === name);

/** The references of `node` to an `arguments` that no scope inside the script binds; `var arguments;` is none. */
function argumentsOfGlobalScope(node: ts.Node): readonly ts.Identifier[] {
  if (ts.isIdentifier(node)) {
    if (node.text !== "arguments" || resolvesBelowScript(node)) return [];
    const { parent } = node;
    if (ts.isVariableDeclaration(parent) && parent.name === node) return parent.initializer ? [node] : [];
    return isNonReferenceName(node) ? [] : [node];
  }
  const found: ts.Identifier[] = [];
  ts.forEachChild(node, (child) => void found.push(...argumentsOfGlobalScope(child)));
  return found;
}

const isMemberStore = (use: ts.Identifier): boolean =>
  isPlainAssignmentTarget(use) &&
  !isAnonymousFunctionDefinition((outermostParenthesized(use).parent as ts.BinaryExpression).right) &&
  !ts.findAncestor(use, (node) => ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isWithStatement(node));
