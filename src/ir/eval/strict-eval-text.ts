// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a sloppy text of an indirect eval may run as code of a strict caller. */
import { identifierWritesOf, isStoreTarget } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { ts } from "../../ts-api.js";
import { type EvalTextSite, strictEvalScript } from "./literal-eval-site.js";

/**
 * Nothing in the text differs between the modes: it is valid strict code, makes no function, stores into no property,
 * which strict code may refuse with an error, and into no name that may be unbound.
 */
export function meansTheSameStrict(call: ts.CallExpression, site: EvalTextSite): boolean {
  const strict = strictEvalScript(call, site);
  if (!strict) return false;
  const bound = new Set([...site.names.varNames, ...scriptGlobalDeclarations(call.getSourceFile()).names]);
  const differs = (node: ts.Node): boolean =>
    ts.isFunctionLike(node) ||
    ts.isClassLike(node) ||
    ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isStoreTarget(node)) ||
    identifierWritesOf(node).some(({ target }) => !bound.has(target.text)) ||
    ts.forEachChild(node, differs) === true;
  return !differs(strict.sourceFile);
}
