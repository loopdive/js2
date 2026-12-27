// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names of an object's properties where code goes through them, if the file spells them all. */
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { isNullish, isPrimitive, type Known } from "./known.js";
import { INDEX, type Key } from "./objects.js";

/** Every key that `for … in` can give, or undefined where the file does not spell them all; `INDEX` for the indexes. */
export function enumerated(value: Known): Set<Key> | undefined {
  const keys = new Set<Key>();
  const seen = new Set<Known["types"]>();
  const visit = ({ types, open: unknown }: Known): boolean => {
    if (seen.has(types)) return true;
    seen.add(types);
    return (
      !unknown &&
      [...types].every((type) => {
        if (type === "string") keys.add(INDEX);
        if (typeof type === "string") return isPrimitive(type);
        const names = type.spelledKeys();
        for (const name of names ?? []) keys.add(name);
        return names !== undefined && visit(type.prototypes);
      })
    );
  };
  return visit(value) ? keys : undefined;
}

const LISTS_NAMES: ReadonlySet<ts.Node | string> = new Set(["Object.keys", "Object.getOwnPropertyNames"]);

/** (#9878) The names that `Object.keys(o)` or `Object.getOwnPropertyNames(o)` lists, also where that has another name. */
export function listedNames(
  list: ts.Expression,
  knownAt: (node: ts.Expression) => Known,
): ReadonlySet<Key> | undefined {
  const call = skipOuterExpressions(list);
  if (!api.isCallExpression(call) || call.arguments.length !== 1 || api.isSpreadElement(call.arguments[0]!))
    return undefined;
  const [callee, listed] = [knownAt(call.expression), knownAt(call.arguments[0]!)];
  if (callee.open || listed.open) return undefined;
  if (callee.types.size === 0) return new Set();
  // Neither undefined nor null gets further. Where nothing has got here yet, there are no names yet.
  const [callees, types] = [callee, listed].map((known) => [...known.types].filter((type) => !isNullish(type)));
  if (!callees!.every((type) => typeof type === "object" && LISTS_NAMES.has(type.origin.at))) return undefined;
  const lists = types!.map((type) => (typeof type === "string" ? undefined : type.ownKeys()));
  return lists.includes(undefined) ? undefined : new Set(lists.flatMap((names) => [...names!]));
}

/** (#9943) The names that `Object.keys(o)[i]` can be, if `isPlain`: an index past the end finds nothing. */
export function nameInList(
  node: ts.Expression,
  knownAt: (node: ts.Expression) => Known,
  isPlain: (at: ts.Node) => boolean,
): ReadonlySet<Key> | undefined {
  const names = api.isElementAccessExpression(node) ? listedNames(node.expression, knownAt) : undefined;
  return names && isPlain(node) ? names : undefined;
}
