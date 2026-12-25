// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a sloppy text of an indirect eval may run as code of a strict caller. */
import { identifierWritesOf, isStoreTarget } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { ts } from "../../ts-api.js";
import { textMayName } from "./eval-name-places.js";
import type { EvalRewrite } from "./eval-rewrite.js";
import { type EvalTextSite, strictEvalScript } from "./literal-eval-site.js";

/**
 * Nothing in the text differs between the modes: it is valid strict code, makes no function that can tell its mode,
 * stores into and deletes no property, which strict code may refuse with an error, and stores into no name that may be
 * unbound, or read-only since the program `observesGlobalObject`.
 */
export function meansTheSameStrict(call: ts.CallExpression, site: EvalTextSite, { file, facts }: EvalRewrite): boolean {
  const strict = strictEvalScript(call, site);
  if (!strict) return false;
  const bound = new Set([...site.names.varNames, ...scriptGlobalDeclarations(file).names]);
  // Only a sloppy function has a `caller` of its own.
  const asksForCaller = textMayName(file.text, "caller");
  // All of a class is strict code anywhere (§11.2.2).
  const differs = (node: ts.Node): boolean =>
    !ts.isClassLike(node) &&
    ((ts.isFunctionLike(node) && (asksForCaller || tellsItsMode(node))) ||
      ts.isDeleteExpression(node) ||
      ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isStoreTarget(node)) ||
      identifierWritesOf(node).some(({ target }) => facts.observesGlobalObject || !bound.has(target.text)) ||
      ts.forEachChild(node, differs) === true);
  return !differs(strict.sourceFile);
}

/**
 * Whether `fn` can tell sloppy from strict code: by its `this`, its `arguments`, a direct eval, or, declared in a block,
 * by the `var` that only sloppy code makes for it (B.3.2).
 */
function tellsItsMode(fn: ts.SignatureDeclaration): boolean {
  const names = (node: ts.Node): boolean =>
    node.kind === ts.SyntaxKind.ThisKeyword ||
    (ts.isIdentifier(node) && (node.text === "arguments" || node.text === "eval")) ||
    ts.forEachChild(node, names) === true;
  const inBlock = ts.isFunctionDeclaration(fn) && !ts.isSourceFile(fn.parent) && !ts.isFunctionLike(fn.parent.parent);
  return inBlock || names(fn);
}
