// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9156) Where a program defines a member and stores into it, by the member's declaration. */
import type { TypeOracle } from "../checker/oracle.js";
import { memberWrites } from "../ir/realm/realm-member-writes.js";
import { stripParens } from "../shared/binding-writes.js";
import { forEachChild, ts } from "../ts-api.js";

/** The value a store puts into a member: `"number"` for `++`, `"unknown"` where the source does not spell it. */
export type MemberStore = ts.Expression | "number" | "unknown";

interface MemberSites {
  /** The member `node` reads under a name the source spells. */
  readonly declarationOf: (node: ts.Expression) => ts.Declaration | undefined;
  /** The declaration of the member, and those in derived classes that may override it. */
  readonly definitions: (member: ts.Declaration) => readonly ts.Declaration[];
  readonly stores: (member: ts.Declaration) => readonly MemberStore[];
}

export function memberSites(oracle: TypeOracle, sources: readonly ts.SourceFile[]): MemberSites {
  const derived = new Map<string, ts.Declaration[]>();
  const stores = new Map<string, { readonly member: ts.Declaration | undefined; readonly value: MemberStore }[]>();
  const declarationOf = (node: ts.Expression): ts.Declaration | undefined => {
    if (ts.isPropertyAccessExpression(node)) return oracle.declarationsOf(node.name)[0];
    return ts.isElementAccessExpression(node) ? oracle.declarationsOf(node.argumentExpression)[0] : undefined;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isClassElement(node) && ts.isClassLike(node.parent) && node.parent.heritageClauses)
      add(derived, nameOf(node), node);
    memberWrites(node, (write) => {
      if (!("receiver" in write) || !write.receiver || write.key === undefined) return;
      const member = ts.isExpression(node) ? declarationOf(node) : undefined;
      add(stores, write.key, { member, value: storedBy(node, write.value) });
    });
    forEachChild(node, visit);
  };
  sources.forEach(visit);
  return {
    declarationOf,
    definitions: (member) => {
      const overriding = ts.isClassElement(member) ? derived.get(nameOf(member) ?? "") : undefined;
      return [member, ...(overriding ?? []).filter((other) => other !== member)];
    },
    // A receiver of unknown type may be the object that has the member.
    stores: (member) =>
      (stores.get(nameOf(member) ?? "") ?? []).flatMap((store) =>
        store.member === undefined || store.member === member ? [store.value] : [],
      ),
  };
}

/** What the store with the target `node` leaves there: the value of `o.n += 1` is the whole assignment's. */
function storedBy(node: ts.Node, value: ts.Expression | undefined): MemberStore {
  const { parent } = node;
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return "number";
  return ts.isBinaryExpression(parent) && stripParens(parent.left) === node ? parent : (value ?? "unknown");
}

function nameOf(member: ts.Declaration): string | undefined {
  const name = ts.isPropertyAccessExpression(member) ? member.name : ts.getNameOfDeclaration(member);
  return name && !ts.isComputedPropertyName(name) && "text" in name ? (name.text as string) : undefined;
}

function add<T>(map: Map<string, T[]>, name: string | undefined, item: T): void {
  if (name === undefined) return;
  const items = map.get(name);
  if (items) items.push(item);
  else map.set(name, [item]);
}
