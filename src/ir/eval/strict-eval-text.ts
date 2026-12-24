// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a sloppy text of an indirect eval may run as code of a strict caller. */
import { foldedEvalStaticSyntaxError, parseEvalSource } from "../../frontend/eval/script.js";
import { identifierWritesOf, isStoreTarget } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { ts } from "../../ts-api.js";
import type { EvalTextSite } from "./literal-eval-site.js";

/**
 * Nothing in the text differs between the modes: it is valid strict code, makes no function, stores into no property,
 * which strict code may refuse with an error, and into no name that may be unbound.
 */
export function meansTheSameStrict(call: ts.CallExpression, { text, names }: EvalTextSite): boolean {
  const strict = parseEvalSource(text, true, true);
  if (foldedEvalStaticSyntaxError(call, false, strict, names, undefined) !== undefined) return false;
  const bound = new Set([...names.varNames, ...scriptGlobalDeclarations(call.getSourceFile()).names]);
  const differs = (node: ts.Node): boolean =>
    ts.isFunctionLike(node) ||
    ts.isClassLike(node) ||
    ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isStoreTarget(node)) ||
    identifierWritesOf(node).some(({ target }) => !bound.has(target.text)) ||
    ts.forEachChild(node, differs) === true;
  return !differs(strict.sourceFile);
}
