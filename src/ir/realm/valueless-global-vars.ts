// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isBindingSiteName, isNonReferenceName, occurrenceIsWriteTarget } from "../../shared/binding-writes.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { resolvesInFunctionVarEnvironment } from "../analysis/ast-scope.js";
import { realmOwnsGlobal } from "../program/builtin-prototype-keys.js";
import { mayIntroduceGlobal } from "./builtin-global-binding.js";

/**
 * (#7672) The `var X;` declarators of `script` that repeat a global `X` the standalone realm holds and make no binding:
 * CreateGlobalVarBinding (§9.1.1.4.17) creates no property where the global object has one, and a declarator without an
 * initializer stores nothing when it runs. A name another declaration binds in the global scope of `sources`, or a
 * write of the global stores into, is left out: its `var` is where the program's value lives.
 */
export function valuelessGlobalVars(
  script: ts.SourceFile,
  sources: readonly ts.SourceFile[],
): ReadonlySet<ts.VariableDeclaration> {
  const repeated = new Set<ts.VariableDeclaration>();
  const replaced = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && realmOwnsGlobal(node.text)) {
      if (repeatsGlobal(node.parent, script)) repeated.add(node.parent);
      else if (isBindingSiteName(node) ? mayIntroduceGlobal(node) : writesGlobal(node)) replaced.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  for (const declaration of repeated)
    if (replaced.has((declaration.name as ts.Identifier).text)) repeated.delete(declaration);
  return repeated;
}

const writesGlobal = (node: ts.Identifier): boolean =>
  !isNonReferenceName(node) && occurrenceIsWriteTarget(node, false) && !resolvesInFunctionVarEnvironment(node);

/** `node` is the `X` of a `var X;` in `script`'s global scope. */
function repeatsGlobal(node: ts.Node, script: ts.SourceFile): node is ts.VariableDeclaration {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || node.initializer || node.type) return false;
  const list = node.parent;
  return (
    node.getSourceFile() === script &&
    ts.isVariableDeclarationList(list) &&
    isVarDeclarationList(list) &&
    !ts.isForInStatement(list.parent) &&
    !ts.isForOfStatement(list.parent) &&
    (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient) === 0 &&
    !ts.findAncestor(
      list,
      (scope) => ts.isFunctionLike(scope) || ts.isClassStaticBlockDeclaration(scope) || ts.isModuleDeclaration(scope),
    )
  );
}
