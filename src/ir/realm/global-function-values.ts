// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8213) The global functions (`parseInt`, `eval`, …) as values: properties the realm seeds on its global object. */
import { GLOBAL_FUNCTION_IDS } from "../../runtime/contracts/native-realm-catalog.js";
import { isNonReferenceName } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { ts } from "../../ts-api.js";
import { mayWriteGlobalKey } from "./builtin-global-binding.js";

/** A candidate global function value. Direct calls, including parenthesized eval, have their own lowering. */
export function isGlobalFunctionValueSite(expr: ts.Identifier): boolean {
  if (!GLOBAL_FUNCTION_IDS.has(expr.text)) return false;
  let site: ts.Expression = expr;
  while (ts.isParenthesizedExpression(site.parent)) site = site.parent;
  return !ts.isCallExpression(site.parent) || site.parent.expression !== site;
}

/**
 * The global functions the realm must not seed, so that an access of their key aborts by name: a source declares the
 * name at its top level, whose value the property does not hold, or a direct call of it keeps the built-in's own plan
 * although code may write or delete the property. A direct call of `eval` checks that at its own site
 * (`eval/literal-dynamic-code.ts`).
 */
export function unseededGlobalFunctions(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  closedSites: ReadonlySet<ts.Node>,
): readonly string[] {
  const called = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && GLOBAL_FUNCTION_IDS.has(node.text) && node.text !== "eval")
      if (!isNonReferenceName(node) && !isGlobalFunctionValueSite(node)) called.add(node.text);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  const declared = new Set(sourceFiles.flatMap((file) => scriptGlobalDeclarations(file).names));
  return [...GLOBAL_FUNCTION_IDS.keys()].filter(
    (name) => declared.has(name) || (called.has(name) && mayWriteGlobalKey(checker, sourceFiles, name, closedSites)),
  );
}
