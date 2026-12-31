// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { hasDynamicScope, identifierWritesOf } from "../../shared/binding-writes.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import { bindingScope } from "./ast-scope.js";

/**
 * (#10129) Whether code can assign a name of the module's own scope after the module has run, which only its functions
 * and the fields of its classes can.
 */
export function writtenLater(module: ts.SourceFile): (name: string) => boolean {
  if (module.text.includes("eval") && hasDynamicScope(module)) return () => true;
  const names = new Set<string>();
  const visit = (node: ts.Node, later: boolean): void => {
    if (later)
      for (const { target } of identifierWritesOf(node)) if (bindingScope(target) === module) names.add(target.text);
    const runsLater = later || opensVarScope(node) || ts.isPropertyDeclaration(node);
    ts.forEachChild(node, (child) => visit(child, runsLater));
  };
  visit(module, false);
  return (name) => names.has(name);
}
