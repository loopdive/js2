// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names of an object's properties where code goes through them, if the file spells them all. */
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import type { Evaluation } from "./evaluation.js";
import {
  isNothing,
  isNullish,
  isPrimitive,
  isText,
  join,
  type Known,
  LEADING_KEYS,
  leadingText,
  objectsOf,
  STRING,
} from "./known.js";
import type { Machine } from "./machine.js";
import { INDEX, isIndex, type Key } from "./objects.js";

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

/** (#9698) What the names of these objects are where code goes through them. `isAll`: also those that `for … in` leaves out. */
export function textOfNames(holders: Known, { leadingKeys }: Pick<Machine, "leadingKeys">, isAll = false): Known {
  const objects = objectsOf(holders);
  const held = LEADING_KEYS.filter((key) => holders.open || objects.some((object) => object.isNamed(key, isAll)));
  return join(STRING, ...leadingKeys.apart(held).map((key) => leadingText(key)));
}

/** The objects, and all that they inherit from. */
export const withPrototypes = (value: Known): Known =>
  join(value, ...objectsOf(value).flatMap((object) => [...object.chain()].map(({ prototypes }) => prototypes)));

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
  const callees = [...callee.types].filter((type) => !isNullish(type));
  if (!callees.every((type) => typeof type === "object" && LISTS_NAMES.has(type.origin.at))) return undefined;
  // Of the primitive values, only texts have names.
  const holders = [...listed.types].filter((type) => !isPrimitive(type) || isText(type));
  const lists = holders.map((type) => (typeof type === "string" ? undefined : type.ownKeys()));
  return lists.includes(undefined) ? undefined : new Set(lists.flatMap((names) => [...names!]));
}

/** (#9943) The names that `Object.keys(o)[i]` can be, where an array has nothing under an index past its end. */
export function nameInList(node: ts.Expression, evaluation: Evaluation): ReadonlySet<Key> | undefined {
  if (!api.isElementAccessExpression(node)) return undefined;
  const { flow, valueHere } = evaluation;
  const names = listedNames(node.expression, valueHere);
  const isInList =
    names !== undefined &&
    evaluation.keysOf(node.argumentExpression).every(isIndex) &&
    isNothing(flow.elements(flow.builtIns.prototype("Array"), node));
  return isInList ? names : undefined;
}
