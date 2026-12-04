// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { collectPatternBindingNames } from "./ast-scope.js";
import { ts } from "../../ts-api.js";
import { annexBBlockFunctions } from "../../shared/annexb-block-functions.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";

const varNames = new WeakMap<ts.FunctionLikeDeclaration, ReadonlySet<string>>();

/** Permanent bindings in a function body's variable environment. A nested class, function or namespace
 * owns its own declarations. Annex B's optional var copy uses the same cancellation rules as lowering. */
function permanentBodyNames(fn: ts.FunctionLikeDeclaration): ReadonlySet<string> {
  const prior = varNames.get(fn);
  if (prior) return prior;
  const names = new Set<string>();
  const binding = (name: ts.BindingName): void => {
    for (const bound of collectPatternBindingNames(name)) names.add(bound);
  };
  fn.parameters.forEach((p) => binding(p.name));
  const body = fn.body;
  if (body && ts.isBlock(body)) {
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.parent === body && node.name) names.add(node.name.text);
      if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isModuleDeclaration(node)) return;
      if (ts.isVariableDeclarationList(node) && isVarDeclarationList(node))
        node.declarations.forEach((d) => binding(d.name));
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
    for (const row of annexBBlockFunctions(fn)) if (row.writesVar) names.add(row.declaration.name.text);
  }
  varNames.set(fn, names);
  return names;
}

/** Start the proof only at the body edge. A parameter initializer does not see body declarations. */
export function resolvesInFunctionVarEnvironment(id: ts.Identifier): boolean {
  for (let child: ts.Node = id, parent = child.parent; parent; child = parent, parent = child.parent) {
    if (
      ts.isFunctionLike(parent) &&
      "body" in parent &&
      parent.body === child &&
      permanentBodyNames(parent as ts.FunctionLikeDeclaration).has(id.text)
    )
      return true;
  }
  return false;
}

/** The name of a local declaration is never installed in the global object. The name of a
 * function declaration is resolved in its parent, independently of its body and parameters. */
export function isFunctionLocalDeclaration(id: ts.Identifier): boolean {
  return ts.findAncestor(id.parent.parent, ts.isFunctionLike) !== undefined;
}

/** A block-scoped declaration in a Script has a lexical home in its block, loop head, or catch.
 * An Annex B block function enters the script variable environment only for an effective var copy. */
export function isScriptLocalDeclaration(id: ts.Identifier): boolean {
  const declaration = id.parent;
  if (ts.isFunctionExpression(declaration) || ts.isClassExpression(declaration)) return true;
  if (ts.isFunctionDeclaration(declaration)) {
    const file = id.getSourceFile();
    return annexBBlockFunctions(file).some((fn) => fn.declaration === declaration && !fn.writesVar);
  }
  let binding: ts.Node = declaration;
  while (ts.isBindingElement(binding) || ts.isArrayBindingPattern(binding) || ts.isObjectBindingPattern(binding))
    binding = binding.parent;
  if (!ts.isVariableDeclaration(binding)) return false;
  if (ts.isCatchClause(binding.parent)) return true;
  const list = binding.parent;
  return (
    ts.isVariableDeclarationList(list) &&
    !!(list.flags & ts.NodeFlags.BlockScoped) &&
    (!ts.isVariableStatement(list.parent) || !ts.isSourceFile(list.parent.parent))
  );
}
