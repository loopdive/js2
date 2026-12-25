// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a sloppy text of an indirect eval may run as code of a strict caller. */
import { identifierWritesOf, isStoreTarget } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { ts } from "../../ts-api.js";
import type { EvalRewrite } from "./eval-rewrite.js";
import { type EvalTextSite, strictEvalScript } from "./literal-eval-site.js";

/**
 * Nothing in the text differs between the modes: it is valid strict code, makes no function, stores into and deletes no
 * property, which strict code may refuse with an error, and stores into no name that may be unbound, or read-only since
 * the program `observesGlobalObject`.
 */
export function meansTheSameStrict(call: ts.CallExpression, site: EvalTextSite, { file, facts }: EvalRewrite): boolean {
  const strict = strictEvalScript(call, site);
  if (!strict) return false;
  const bound = new Set([...site.names.varNames, ...scriptGlobalDeclarations(file).names]);
  const differs = (node: ts.Node): boolean =>
    ts.isFunctionLike(node) ||
    ts.isClassLike(node) ||
    ts.isDeleteExpression(node) ||
    ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isStoreTarget(node)) ||
    identifierWritesOf(node).some(({ target }) => facts.observesGlobalObject || !bound.has(target.text)) ||
    ts.forEachChild(node, differs) === true;
  return !differs(strict.sourceFile);
}
