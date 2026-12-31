// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3783 — proof for the function-local `var` subset that the IR can represent
// with its existing lexical local/slot model.

import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { opensVarScope, parametersOf } from "../../shared/var-scopes.js";
import { forEachChild, ts } from "../../ts-api.js";

function addBindingNames(name: ts.BindingName, counts: Map<string, number>): void {
  if (ts.isIdentifier(name)) {
    counts.set(name.text, (counts.get(name.text) ?? 0) + 1);
    return;
  }
  for (const element of name.elements) {
    if (!ts.isOmittedExpression(element)) addBindingNames(element.name, counts);
  }
}

/**
 * Every binding of a function body (or script) outside nested functions: each name's count over parameters,
 * variable, function, class and catch declarations at any block depth, and the `var` declarations. With
 * `overlappingOnly` the count is of a `var` of the body's own statements: a block's `let`, `const` or class of its name
 * and a catch's plain parameter are other bindings, which hide it where they are in scope (`block-shadowing.ts`).
 */
function collectBindings(
  body: ts.Node,
  parameterNames: Iterable<string>,
  overlappingOnly = false,
): { bindingCounts: Map<string, number>; varDeclarations: ts.VariableDeclaration[]; containsForOf: boolean } {
  const bindingCounts = new Map<string, number>();
  for (const name of parameterNames) bindingCounts.set(name, 1);
  const varDeclarations: ts.VariableDeclaration[] = [];
  let containsForOf = false;
  const visit = (node: ts.Node): void => {
    if (node !== body && opensVarScope(node)) {
      if (ts.isFunctionDeclaration(node) && node.name) {
        bindingCounts.set(node.name.text, (bindingCounts.get(node.name.text) ?? 0) + 1);
      }
      return;
    }
    if (ts.isForOfStatement(node)) containsForOf = true;
    if (ts.isVariableDeclaration(node)) {
      const isVar = ts.isVariableDeclarationList(node.parent) && isVarDeclarationList(node.parent);
      if (isVar) varDeclarations.push(node);
      if (isVar || !overlappingOnly) addBindingNames(node.name, bindingCounts);
    } else if (ts.isClassDeclaration(node) && node.name && !overlappingOnly) {
      bindingCounts.set(node.name.text, (bindingCounts.get(node.name.text) ?? 0) + 1);
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      if (!overlappingOnly || !ts.isIdentifier(node.variableDeclaration.name))
        addBindingNames(node.variableDeclaration.name, bindingCounts);
    }
    forEachChild(node, visit);
  };
  forEachChild(body, visit);
  return { bindingCounts, varDeclarations, containsForOf };
}

const repeatedNames = new WeakMap<ts.Node, ReadonlySet<string>>();
const repeatedFunctionVars = new WeakMap<ts.Node, ReadonlySet<string>>();

/**
 * (#7354) Whether the `var` `declaration` shares its name with another binding of its function (or script): a second
 * `var` at any block depth, a parameter, a function or an overlapping catch pattern, and for a `var` in a block also a
 * class, a catch or a lexical declaration. Lowering binds a `var` in its own block, so a repeat would open a second,
 * separate local where JavaScript has one hoisted binding.
 */
export function isRepeatedVarBinding(declaration: ts.VariableDeclaration, name: string): boolean {
  if (!ts.isVariableDeclarationList(declaration.parent) || !isVarDeclarationList(declaration.parent)) return false;
  let owner: ts.Node = declaration;
  while (owner.parent && !opensVarScope(owner)) owner = owner.parent;
  // A var declared directly in the function body cannot be inside a block or
  // catch that declares its name: they hide it and restore the enclosing scope
  // on exit. Keep the conservative count for nested vars, especially var
  // initializers within a same-name catch.
  const statement = declaration.parent.parent;
  const ofBody = opensVarScope(owner) && ts.isVariableStatement(statement) && statement.parent === owner.body;
  const cache = ofBody ? repeatedFunctionVars : repeatedNames;
  let names = cache.get(owner);
  if (!names) {
    const body = opensVarScope(owner) ? owner.body! : owner;
    const parameters = new Map<string, number>();
    if (opensVarScope(owner)) for (const parameter of parametersOf(owner)) addBindingNames(parameter.name, parameters);
    const { bindingCounts } = collectBindings(body, parameters.keys(), ofBody);
    names = new Set([...bindingCounts].flatMap(([name, count]) => (count > 1 ? [name] : [])));
    cache.set(owner, names);
  }
  return names.has(name);
}
