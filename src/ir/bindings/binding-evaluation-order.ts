// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isNonReferenceName } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

/**
 * Whether binding `name`, with its default, may read one of the `pending` names before it is initialized. A pattern
 * evaluates an element's computed key, then its default, then binds it, left to right (§8.6.2); every name bound here
 * leaves `pending`. By name, closures included, as they may run before the binding.
 */
export function readsPendingName(
  name: ts.BindingName,
  initializer: ts.Expression | undefined,
  pending: Set<string>,
): boolean {
  if (initializer && namesPending(initializer, pending)) return true;
  if (ts.isIdentifier(name)) {
    pending.delete(name.text);
    return false;
  }
  return name.elements.some((element) => {
    if (ts.isOmittedExpression(element)) return false;
    const key = element.propertyName;
    return (
      (key && ts.isComputedPropertyName(key) && namesPending(key.expression, pending)) ||
      readsPendingName(element.name, element.initializer, pending)
    );
  });
}

function namesPending(node: ts.Node, pending: ReadonlySet<string>): boolean {
  return ts.isIdentifier(node)
    ? pending.has(node.text) && !isNonReferenceName(node)
    : (ts.forEachChild(node, (child) => namesPending(child, pending) || undefined) ?? false);
}
