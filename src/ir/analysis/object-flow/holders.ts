// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10944) Which classes of a program are like a list, a tree or a box: each object holds what its maker puts into it.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { KnownTypes } from "./known-types.js";
import { isArray, isNullish, isNumber, type Known, objectsOf, type Type } from "./known.js";
import type { AbstractObject } from "./objects.js";
import { instancesOf } from "./sealed-layouts.js";

/** What the values are, where objects of one class count as the same. */
function kindsOf({ types }: Known): ReadonlySet<unknown> {
  const kind = (type: Type): unknown => {
    if (typeof type === "string") return isNumber(type) ? "number" : type;
    return isArray(type) ? "array" : type.code ? "function" : type.origin.at;
  };
  return new Set([...types].filter((type) => !isNullish(type)).map(kind));
}

/**
 * The classes whose objects are worth telling apart: several places make them, each object holds values of several kinds
 * with those of the others, and methods that they share read what it holds. What only such methods make belongs to them,
 * as the nodes of a tree do.
 */
export function holdersOf(known: KnownTypes): ReadonlySet<ts.Node> {
  const { places, read } = usesOf(known);
  const classAround = (node: ts.Node): ts.Node | undefined => api.findAncestor(node, api.isClassLike);
  const makersOf = ({ origin }: AbstractObject): readonly ts.Node[] => places.get(origin.at) ?? [];
  const isMadeIn = (object: AbstractObject, owners: ReadonlySet<unknown>): boolean => {
    const makers = makersOf(object);
    return makers.length > 0 && makers.every((maker) => owners.has(classAround(maker)));
  };
  const found = new Set<ts.Node>();
  const isApart = ({ origin }: AbstractObject): boolean => found.has(origin.at as ts.Node);
  const isMixed = (object: AbstractObject, value: Known, seen: ReadonlySet<AbstractObject>): boolean => {
    if (kindsOf(value).size > 1) return true;
    const inside = objectsOf(value).filter((each) => !seen.has(each));
    return inside.some((each) => isApart(each) || holdsSeveral(each, object, seen));
  };
  /** Of what `object` holds: an array, or what only the methods of its class make. */
  const holdsSeveral = (held: AbstractObject, object: AbstractObject, seen: ReadonlySet<AbstractObject>): boolean =>
    (isArray(held) || isMadeIn(held, new Set([object.origin.at]))) &&
    [...held.entries()].some(([, value]) => isMixed(isArray(held) ? object : held, value, new Set([...seen, held])));
  const isShared = (object: AbstractObject): boolean => {
    const names = [...(read.get(object) ?? [])];
    return makersOf(object).length > 1 && names.some((name) => isMixed(object, object.stored(name), new Set([object])));
  };
  const isPartOfOne = (object: AbstractObject): boolean =>
    isMadeIn(object, found) && [...object.entries()].some(([, value]) => isMixed(object, value, new Set([object])));
  const instances = instancesOf(known.flow);
  for (let before = -1; before !== found.size; ) {
    before = found.size;
    for (const object of instances)
      if (!isApart(object) && (isShared(object) || isPartOfOne(object))) found.add(object.origin.at as ts.Node);
  }
  return found;
}

/** The `new`s that make the objects of each class, and the names that methods read of `this`. */
function usesOf({ sources, expression }: KnownTypes) {
  const places = new Map<unknown, ts.Node[]>();
  const read = new Map<AbstractObject, Set<string>>();
  const visit = (node: ts.Node): void => {
    if (api.isNewExpression(node))
      for (const { origin } of objectsOf(expression(node.expression)))
        places.set(origin.at, [...(places.get(origin.at) ?? []), node]);
    if (api.isPropertyAccessExpression(node) && node.expression.kind === api.SyntaxKind.ThisKeyword) {
      const code = api.findAncestor(node, (each) => api.isFunctionLike(each) && !api.isArrowFunction(each));
      for (const object of code && !api.isConstructorDeclaration(code) ? objectsOf(expression(node.expression)) : [])
        if (object.origin.at !== code) read.set(object, (read.get(object) ?? new Set()).add(node.name.text));
    }
    api.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return { places, read };
}
