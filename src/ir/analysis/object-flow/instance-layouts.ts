// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8940) Whether the objects that a constructor makes can have a fixed layout, read off the finished flow. Anything
// that is not shown leaves the constructor open.
import type { OpenLayout, SealedLayoutRefusal } from "../../program/sealed-layouts.js";
import type { ts } from "../../../ts-api.js";
import { isPrimitive, objectsOf } from "./known.js";
import type { AbstractObject } from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";

const OBJECT_PROTOTYPE = "Object.prototype";

const refuse = (reason: SealedLayoutRefusal, detail?: string): OpenLayout => ({ kind: "open", reason, detail });

/** The objects that serve as a prototype. */
export const prototypesOf = (flow: ProgramFlow): ReadonlySet<AbstractObject> =>
  new Set([...flow.objects()].flatMap(({ prototypes }) => objectsOf(prototypes)));

/** The prototypes of `instance`, the nearest one first, without itself. */
export const chainAbove = (instance: AbstractObject): AbstractObject[] =>
  [...instance.chain()].filter((object) => object !== instance);

/** Why the objects that `maker` makes need their general form, or undefined where they do not. */
export function whyOpen(
  flow: ProgramFlow,
  maker: ts.Node,
  prototypes: ReadonlySet<AbstractObject>,
): OpenLayout | undefined {
  const [instance, ...others] = flow.allMadeAt(maker, "instance");
  if (!instance) return refuse("never constructed");
  if (others.length > 0) return refuse("made several times");
  const use = flow.uses.of(instance);
  if (use) return refuse(use.reason, use.detail);
  if (instance.isHandedOut) return refuse("leaves the program");
  if (instance.isOpenEnded) return refuse("computed key");
  if (instance.hasAccessors) return refuse("accessor");
  if (prototypes.has(instance)) return refuse("serves as a prototype");
  const results = flow.functions.reached(maker).map(({ result }) => result);
  if (results.some(({ types, open }) => open || ![...types].every(isPrimitive)))
    return refuse("returns another object");
  return whyPrototypeOpen(flow, instance);
}

function whyPrototypeOpen(flow: ProgramFlow, instance: AbstractObject): OpenLayout | undefined {
  const given = flow.madeWith(instance, "function")?.own().get("prototype");
  if (!given || given.open || objectsOf(given).length !== given.types.size) return refuse("open prototype");
  for (const object of instance.chain()) if (object.prototypes.open) return refuse("open prototype");
  for (const above of chainAbove(instance)) {
    const isRoot = above.at === OBJECT_PROTOTYPE;
    if (above.isBuiltIn && !isRoot) return refuse("open prototype", String(above.at));
    if (above.isHandedOut || above.isOpenEnded || above.isIterable || above.code) return refuse("open prototype");
    if (above.hasAccessors) return refuse("accessor", "on the prototype");
    for (const name of instance.own().keys()) {
      const isThere = above.own().has(name) || (isRoot && name in Object.prototype);
      // A store creates the field unless the property above is read-only, which only a built-in can make it.
      if (isThere && !(instance.isAlways(name) && !isRoot && !flow.uses.of(above)))
        return refuse("field on the prototype", name);
    }
  }
  return undefined;
}

/** Whether every object of the constructor inherits from the same one. */
export function hasOnePrototype(flow: ProgramFlow, instance: AbstractObject): boolean {
  const [above, ...others] = objectsOf(instance.prototypes);
  const maker = flow.madeWith(instance, "function");
  return above?.isMadeOnce === true && others.length === 0 && maker?.isMadeOnce === true;
}
