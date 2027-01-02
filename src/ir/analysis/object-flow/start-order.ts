// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9664) The order in which each object of one kind gets its first properties, and those that come later. (#10886) Of
// these, a struct has one at most in a slot.
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import type { StartOrder } from "./constructor-fields.js";
import { isPrimitive, type Known, UNDEFINED } from "./known.js";
import { type AbstractObject, canNameSlot, isPrivate } from "./objects.js";

/** Whether the literal only gives values to properties that it names, each once. */
export function isPlainLiteral(node: ts.Node): node is ts.ObjectLiteralExpression {
  if (!api.isObjectLiteralExpression(node)) return false;
  const names = node.properties.map((property) => {
    const isValue = api.isPropertyAssignment(property) || api.isShorthandPropertyAssignment(property);
    const { name } = property;
    return isValue && name && (api.isIdentifier(name) || api.isStringLiteral(name)) ? name.text : undefined;
  });
  return names.every((name) => name !== undefined && canNameSlot(name)) && new Set(names).size === names.length;
}

export function startOrderOf(object: AbstractObject): StartOrder | undefined {
  const { at } = object.origin;
  if (typeof at !== "string" && isPlainLiteral(at))
    return {
      order: at.properties.map(({ name }) => (name as ts.Identifier | ts.StringLiteral).text),
      hidden: new Set(),
    };
  const [first, ...others] = [...object.starts.values()].map((start) => start());
  const isSame = others.every((other) => first && other && isSameOrder(first, other));
  return isSame ? first : undefined;
}

const isSameOrder = (one: StartOrder, other: StartOrder): boolean =>
  one.order.join() === other.order.join() && [...one.hidden].join() === [...other.hidden].join();

/** Those of the `names` that stores add later, if it comes to that, or undefined where the order is not known. */
function lateNames(object: AbstractObject, names: readonly string[]): readonly string[] | undefined {
  const start = startOrderOf(object);
  return start && names.filter((name) => !isPrivate(name) && !start.order.includes(name));
}

/** Whether a slot that holds what the prototypes give says that the object does not have the field. */
function isSeenOnceStored(object: AbstractObject, name: string): boolean {
  const own = object.stored(name);
  const above = [...object.chain()].filter((each) => each !== object && each.offers(name));
  const inherited = above.length > 0 ? above.map((each) => each.stored(name)) : [UNDEFINED];
  const isApart = ({ types, open }: Known): boolean =>
    !open &&
    types.size > 0 &&
    [...types].every((type) => !own.types.has(type) && (!isPrimitive(type) || !above.length));
  return !own.open && inherited.every(isApart);
}

/** The one of the fields `names` that a store adds later, where there is one; undefined where the structs do not tell. */
export function lateField(object: AbstractObject, names: readonly string[]): { readonly late?: string } | undefined {
  const later = lateNames(object, names);
  if (!later || later.length > 1) return undefined;
  const [late] = later;
  return late === undefined || isSeenOnceStored(object, late) ? { late } : undefined;
}

/**
 * (#10886) A slot tells of one late property whether it is there, and nothing in which order several came. The object
 * that holds the elements of a struct does both (`element-holders.ts`). That is for those that only stores under a key
 * in brackets can mean, as "undefined" in `target[name] = …`, which hardly ever run.
 */
export function namesBeside(object: AbstractObject, names: readonly string[]): ReadonlySet<string> {
  const isBeside = (name: string): boolean => object.isOnlyUnderKeys(name) && !object.runsCode(name);
  return new Set(lateField(object, names) ? [] : lateNames(object, names)?.filter(isBeside));
}
