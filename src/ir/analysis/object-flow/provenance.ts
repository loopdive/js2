// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) Which of the objects that the file did not make a value can be, and what a property of an unknown one is.
import { isEngineMethod } from "./engine-properties.js";
import { From, join, type Known, objectsOf } from "./known.js";
import { type AbstractObject, ANY, type Key, SYMBOL } from "./objects.js";

/** Objects that others use too: the paths of built-in ones, and where unknown ones come from. */
export interface Shared {
  readonly builtIns: readonly string[];
  readonly from: readonly (keyof typeof From)[];
}

const OWN = From.given | From.made;

const pathOf = ({ origin: { at } }: AbstractObject): string => at as string;

export function sharedIn(value: Known): Shared | undefined {
  const builtIns = objectsOf(value).filter(({ isBuiltIn }) => isBuiltIn);
  const bits = (value.open?.from ?? 0) & ~OWN;
  if (builtIns.length === 0 && bits === 0) return undefined;
  const from = (Object.keys(From) as (keyof typeof From)[]).filter((name) => bits & From[name]);
  return { builtIns: builtIns.map(pathOf), from };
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

/** What the property `key` of a value from `from` is; `isAnyKey` where a key that is not spelled finds all there is. */
export function propertyFrom(from: number, key: Key, isAnyKey: boolean): number {
  let result = from & (From.reached | From.code);
  if (from & (From.host | From.loader)) {
    result |= key === "require" || key === "getBuiltinModule" ? From.loader : From.host;
    // A class of the host has a prototype of its own.
    if (LEADS_AWAY.has(key) && key !== "prototype") result |= From.reached;
  }
  if (from & (OWN | From.method)) {
    result |= LEADS_AWAY.has(key) ? From.reached : From.given;
    if (key === SYMBOL || (typeof key === "string" && isEngineMethod(key))) result |= From.method;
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
