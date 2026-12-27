// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The uses scan for a value on #7280's dynamic module home: which references
 * to a binding the dynamic arms answer as node does. Every consumer must accept
 * all of a binding's references before the selector claims it. The scan is
 * shared; each consumer supplies only its allow-list as a {@link ServedUsePolicy}:
 *   - #7335's open `$Object` (`var o = {}`, `dynamic-home-open-object.ts`);
 *   - #7340's primitive wrapper (`var w = new String(s)`, `wrapper-construction.ts`).
 *
 * The member screen is shared. The dynamic member read (`__dyn_member_get`)
 * answers own properties only, so a key the value may inherit is never served,
 * and neither is a call, through which other code could install an own member.
 */

import { ts } from "../../ts-api.js";

/** Every identifier named like `name` in `owner`, `name` itself excluded: property names and shadowing bindings count, which can only refuse more. */
export function referencesNamed(name: ts.Identifier, owner: ts.Node): ts.Identifier[] {
  const references: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      if (node.text === name.text && node !== name) references.push(node);
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(owner, visit);
  return references;
}
