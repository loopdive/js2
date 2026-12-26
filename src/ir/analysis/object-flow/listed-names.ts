// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names of an object's properties where code goes through them, if the file spells them all. */
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { isNullish, isPrimitive, type Known } from "./known.js";

/** Every key that `for … in` can give, with "0" for any index of a string, or undefined where the file does not spell them all. */
export function enumerated(value: Known): Set<string> | undefined {
  const keys = new Set<string>();
  const seen = new Set<Known["types"]>();
  const visit = ({ types, open: unknown }: Known): boolean => {
    if (seen.has(types)) return true;
    seen.add(types);
    return (
      !unknown &&
      [...types].every((type) => {
        if (type === "string") keys.add("0");
        if (typeof type === "string") return isPrimitive(type);
        const names = type.spelledNames();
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
): ReadonlySet<string> | undefined {
  const call = skipOuterExpressions(list);
  if (!api.isCallExpression(call) || call.arguments.length !== 1 || api.isSpreadElement(call.arguments[0]!))
    return undefined;
  const [callee, listed] = [knownAt(call.expression), knownAt(call.arguments[0]!)];
  if (callee.open || listed.open) return undefined;
  // Neither undefined nor null gets further. Where nothing has got here yet, there are no names yet.
  const [callees, types] = [callee, listed].map((known) => [...known.types].filter((type) => !isNullish(type)));
  if (!callees!.every((type) => typeof type === "object" && LISTS_NAMES.has(type.origin.at))) return undefined;
  const lists = types!.map((type) => (typeof type === "string" ? undefined : type.ownNames()));
  return lists.includes(undefined) ? undefined : new Set(lists.flatMap((names) => [...names!]));
}
