// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) Which of the objects that the file did not make a value can be, and what a property of an unknown one is.
import { isEngineMethod } from "./engine-properties.js";
import { BOXES, From, isPrimitive, join, keep, type Known, NONE, objectsOf } from "./known.js";
import { type AbstractObject, ANY, type Key, SYMBOL } from "./objects.js";

/** Objects that others use too: the paths of built-in ones, and where unknown ones come from. */
export interface Shared {
  readonly builtIns: readonly string[];
  readonly from: readonly (keyof typeof From)[];
}

const OWN = From.given | From.made;

const pathOf = ({ origin: { at } }: AbstractObject): string => at as string;

const isShared = ({ isBuiltIn, isByMistake }: AbstractObject): boolean => isBuiltIn && !isByMistake;

export function sharedIn(value: Known): Shared | undefined {
  const builtIns = objectsOf(value).filter(isShared);
  const bits = (value.open?.from ?? 0) & ~OWN;
  if (builtIns.length === 0 && bits === 0) return undefined;
  const from = (Object.keys(From) as (keyof typeof From)[]).filter((name) => bits & From[name]);
  return { builtIns: builtIns.map(pathOf), from };
}

/** The objects of the language, and unknown ones that come from one of the places `from`. */
export function sharedPart(value: Known, from: number = From.reached | From.code): Known {
  const bits = (value.open?.from ?? 0) & from;
  const { types } = keep(value, (type) => (typeof type === "string" ? !isPrimitive(type) : isShared(type)));
  if (types.size === 0 && bits === 0) return NONE;
  return { types, open: bits ? { ...value.open!, from: bits } : undefined };
}

/** Keys that can lead from any object to a class or a prototype, or from a function to its caller. */
const LEADS_AWAY: ReadonlySet<Key> = new Set<Key>([
  "__proto__",
  "constructor",
  "prototype",
  "caller",
  "arguments",
  "callee",
  "__lookupGetter__",
  "__lookupSetter__",
]);

export const RUNS_ITSELF: ReadonlySet<Key> = new Set<Key>(["call", "apply", "bind"]);

/** The language has a method of this name. */
const isMethodKey = (key: Key): boolean => key === SYMBOL || (typeof key === "string" && isEngineMethod(key));

/** What the property `key` of a value from `from` is; `isAnyKey` where a key that is not spelled finds all there is. */
export function propertyFrom(from: number, key: Key, isAnyKey: boolean): number {
  let result = from & (From.reached | From.code | BOXES);
  if (from & (From.host | From.loader)) {
    result |= key === "require" || key === "getBuiltinModule" ? From.loader : From.host;
    // A class of the host has a prototype of its own.
    if (LEADS_AWAY.has(key) && key !== "prototype") result |= From.reached;
  }
  if (isMethodKey(key) && from & (From.host | OWN | From.method)) result |= From.method;
  if (from & (OWN | From.method)) {
    result |= LEADS_AWAY.has(key) ? From.reached : From.given;
    if (RUNS_ITSELF.has(key)) result |= from & From.made;
  }
  return isAnyKey && key === ANY ? result | From.reached : result;
}

/** The values, and all that is stored in the objects among them. */
export function reachable(values: Known): Known {
  const seen = new Set<AbstractObject>();
  const visit = (known: Known): Known[] => [
    known,
    ...objectsOf(known).flatMap((object) => {
      if (seen.has(object) || object.isBuiltIn) return [];
      seen.add(object);
      return visit(object.held());
    }),
  ];
  return join(...visit(values));
}

/**
 * What a call of `callee`, of which nothing is known, gets of the objects that the language shares. A method by the
 * name of one of the language only calls the functions, as in `list.map(Number)`, or keeps them as `list.push(Array)`
 * does, which the model of the method shows.
 */
export function handedTo(callee: Known, args: Known): Known {
  const isMethod = ((callee.open?.from ?? 0) & From.method) !== 0;
  const values = reachable(args);
  return sharedPart(isMethod ? keep(values, (type) => typeof type === "string" || !type.code) : values);
}
