// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Where a lookup that starts in one object of the analysis ends: in the object itself, or in one above it.
import { engineProperty } from "../../../src/ir/analysis/object-flow/engine-properties.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { accessorsAbove, settledPrototypes } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { inheritedValue } from "../../../src/ir/classes/sealed-constructors.ts";
import type { Found } from "./answers.mts";
import type { ObjectForms } from "./object-forms.mts";

/** Each with `isRead`: not only a store, which leaves a property that is fixed as it is. */
export interface PropertyHolders {
  /** The language's own member of a built-in object, where no code of the program can have changed it. */
  ownMember(object: AbstractObject, key: string): Found | undefined;
  /** The property of the one object itself, where it is a plain one. */
  slot(object: AbstractObject, key: string, isRead: boolean): Found | undefined;
  /** Whether a read can come before the object has the property itself, and then finds what is above. */
  canLack(object: AbstractObject, key: string): boolean;
  /** The place of a property in the object that a lookup finds it in. */
  heldIn(holder: AbstractObject, key: string, isRead: boolean): Found | undefined;
  /** What the object finds above itself: accessors, one value for good, or the property of one object. */
  above(object: AbstractObject, key: string, isRead: boolean): Found | undefined;
}

/** No object that the value looks in has the property, so a read gives undefined. */
export const ABSENT: Found = { in: "prototype", at: "absent" };

export function propertyHolders(known: KnownTypes, forms: ObjectForms): PropertyHolders {
  const { builtIns } = known.flow;

  const ownMember = (object: AbstractObject, key: string): Found | undefined => {
    const form = forms.layoutOf(object);
    const isKept =
      form?.form === "built-in" &&
      engineProperty(form.path, key) !== undefined &&
      builtIns.keepsMethods(form.path, [key]);
    return isKept ? { in: "built-in", at: `${form.path}.${key}` } : undefined;
  };

  const slot = (object: AbstractObject, key: string, isRead: boolean): Found | undefined => {
    // A class has its `prototype` from the start and for good: a read finds it there, and a store changes nothing.
    const isKept = !object.isFixed(key) || object.isDefinedOnce(key) || (isRead && object.isAlways(key));
    const isPlain = isKept && !object.runsCode(key) && !object.isRemoved(key);
    return forms.namesOfOne(object)?.includes(key) && isPlain ? { in: "slot", at: object } : undefined;
  };

  const canLack = (object: AbstractObject, key: string): boolean => {
    const [, ...parents] = object.chain();
    return !object.isAlways(key) && parents.some((each) => each.offers(key));
  };

  const heldIn = (holder: AbstractObject, key: string, isRead: boolean): Found | undefined =>
    ownMember(holder, key) ?? (canLack(holder, key) ? undefined : slot(holder, key, isRead));

  const above = (object: AbstractObject, key: string, isRead: boolean): Found | undefined => {
    const holder = settledPrototypes(object, key)?.find((each) => each.offers(key));
    if (holder && accessorsAbove(object, key)) return { in: "accessor", at: holder };
    const member = holder && ownMember(holder, key);
    if (member || !inheritedValue(object, key, known)) return member ?? (holder && heldIn(holder, key, isRead));
    return holder ? { in: "prototype", at: holder } : ABSENT;
  };

  return { ownMember, slot, canLack, heldIn, above };
}
