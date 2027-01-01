// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10944) Which classes of a program are like a list, a tree or a box: each object holds what its maker puts into it.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { entry } from "./contexts.js";
import type { KnownTypes } from "./known-types.js";
import { isArray, isNullish, isNumber, type Known, objectsOf, type Type } from "./known.js";
import type { AbstractObject } from "./objects.js";
import { instancesOf } from "./sealed-layouts.js";

/**
 * The classes whose objects are worth telling apart: several places make them, each object holds values of several kinds
 * with those of the others, and methods that they share read what it holds. What only such methods make belongs to them,
 * as the nodes of a tree do.
 */
export function holdersOf(known: KnownTypes): ReadonlySet<ts.Node> {
  const found = new Set<ts.Node>();
  const { placesOf, namesRead } = usesOf(known);
  const search = { placesOf, found };
  const isShared = (object: AbstractObject): boolean =>
    placesOf(object).length > 1 &&
    namesRead(object).some((name) => holdsSeveralKinds(object, object.stored(name), search));
  const isPartOfOne = (object: AbstractObject): boolean =>
    isMadeIn(placesOf(object), found) &&
    [...object.entries()].some(([, value]) => holdsSeveralKinds(object, value, search));
  const instances = instancesOf(known.flow);
  for (let before = -1; before !== found.size; ) {
    before = found.size;
    for (const object of instances)
      if (!found.has(nodeOf(object)) && (isShared(object) || isPartOfOne(object))) found.add(nodeOf(object));
  }
  return found;
}

const nodeOf = ({ origin }: AbstractObject): ts.Node => origin.at as ts.Node;

/** What the values are, where objects of one class count as the same. */
function kindsOf({ types }: Known): ReadonlySet<unknown> {
  const kind = (type: Type): unknown => {
    if (typeof type === "string") return isNumber(type) ? "number" : type;
    return isArray(type) ? "array" : type.code ? "function" : type.origin.at;
  };
  return new Set([...types].filter((type) => !isNullish(type)).map(kind));
}

interface Search {
  placesOf(object: AbstractObject): readonly ts.Node[];
  readonly found: ReadonlySet<ts.Node>;
}

/** Whether `value`, which `object` holds, is of several kinds, or an array or object of its own that holds such. */
function holdsSeveralKinds(
  object: AbstractObject,
  value: Known,
  search: Search,
  seen = new Set<AbstractObject>([object]),
): boolean {
  if (kindsOf(value).size > 1) return true;
  const isOwn = (held: AbstractObject): boolean =>
    isArray(held) || isMadeIn(search.placesOf(held), new Set([nodeOf(object)]));
  for (const held of objectsOf(value)) {
    if (search.found.has(nodeOf(held))) return true;
    if (seen.has(held) || !isOwn(held)) continue;
    seen.add(held);
    const holder = isArray(held) ? object : held;
    if ([...held.entries()].some(([, inside]) => holdsSeveralKinds(holder, inside, search, seen))) return true;
  }
  return false;
}

/** Whether only code of the classes `owners` is at the places. */
const isMadeIn = (places: readonly ts.Node[], owners: ReadonlySet<ts.Node | undefined>): boolean =>
  places.length > 0 && places.every((place) => owners.has(api.findAncestor(place, api.isClassLike)));

/** The `new`s that make the objects of each class, and the names that methods read of `this`. */
function usesOf({ sources, expression }: KnownTypes) {
  const places = new Map<unknown, ts.Node[]>();
  const read = new Map<AbstractObject, Set<string>>();
  const addRead = (node: ts.PropertyAccessExpression): void => {
    const code = api.findAncestor(node, (each) => api.isFunctionLike(each) && !api.isArrowFunction(each));
    if (!code || api.isConstructorDeclaration(code)) return;
    for (const object of objectsOf(expression(node.expression)))
      if (object.origin.at !== code) entry(read, object, () => new Set()).add(node.name.text);
  };
  const visit = (node: ts.Node): void => {
    if (api.isNewExpression(node))
      for (const { origin } of objectsOf(expression(node.expression))) entry(places, origin.at, () => []).push(node);
    if (api.isPropertyAccessExpression(node) && node.expression.kind === api.SyntaxKind.ThisKeyword) addRead(node);
    api.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return {
    placesOf: ({ origin }: AbstractObject): readonly ts.Node[] => places.get(origin.at) ?? [],
    namesRead: (object: AbstractObject): readonly string[] => [...(read.get(object) ?? [])],
  };
}
