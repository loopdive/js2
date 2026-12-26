// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9702) The accessors that an object finds on its prototypes under a name whenever code reads or stores it, so that
// it never gets a property of its own there.
import { objectsOf } from "./known.js";
import type { AbstractObject, Accessor } from "./objects.js";

/** The function that a read and a store run, or undefined where the property has none. */
export type AccessorPair = Readonly<Record<Accessor, AbstractObject | undefined>>;

/** The accessors for `name`, where every such object has the same ones from the start and for good. */
export function inheritedAccessors(object: AbstractObject, name: string): AccessorPair | undefined {
  const [, ...above] = object.chain();
  const [holder, ...others] = above.filter((each) => each.offers(name));
  if (!holder || others.length > 0 || !object.hasOneChain) return undefined;
  // A store never gives the object a property of its own there, but a definition does.
  if (object.isFixed(name)) return undefined;
  // What the file does not name can define another property, or delete this one.
  if (above.some((each) => each.isHandedOut || each.listed || each.isRemoved(name))) return undefined;
  if (holder.lastAccessor(name) >= object.born || holder.hasValue(name)) return undefined;
  const [getters, setters] = [holder.accessor("get", name), holder.accessor("set", name)];
  if ([getters, setters].some(({ types, open }) => open || types.size > 1)) return undefined;
  const [get, set] = [objectsOf(getters)[0], objectsOf(setters)[0]];
  return get || set ? { get, set } : undefined;
}
