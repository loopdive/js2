// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Where an access finds its property, over all the values that reach it: the place for each object with a
// form, and for each kind of primitive value.
import { isSameArrayKind } from "../../../src/ir/analysis/object-flow/array-forms.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { isNullish, PROTOTYPE_OWNERS, type Type } from "../../../src/ir/analysis/object-flow/known.ts";
import { type AbstractObject, isIndexName, oneObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { settledPrototypes } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import type { Answers, Found } from "./answers.mts";
import type { ObjectForms } from "./object-forms.mts";
import { ABSENT, propertyHolders } from "./property-holders.mts";

/** What a text and an array have themselves. */
const LENGTH = "length";

const asList = (found: Found | undefined): readonly Found[] | undefined => found && [found];

/** Two arrays of one kind are one place, and the slot of an object is another place than a value kept on it. */
function isSamePlace(one: Found, other: Found): boolean {
  if (one.in !== "element" || other.in !== "element") return one.in === other.in && one.at === other.at;
  if (one.at === "String" || other.at === "String") return one.at === other.at;
  return isSameArrayKind(one.at, other.at);
}

export function propertyPlaces(known: KnownTypes, forms: ObjectForms): Answers["accessOf"] {
  const { builtIns } = known.flow;
  const { ownMember, slot, accessors, hasItself, canLack, heldIn, above } = propertyHolders(known, forms);

  /** Undefined where the property has no known place. A read of one object's property can also find what is above. */
  const inObject = (object: AbstractObject, key: string, isRead: boolean): readonly Found[] | undefined => {
    const form = forms.layoutOf(object);
    if (!form) return undefined;
    if (form.form === "array" && (isIndexName(key) || key === LENGTH)) return [{ in: "element", at: form.kind }];
    if (form.form === "fields" && form.layout.fields.some(({ name }) => name === key))
      return [{ in: "field", at: form.layout }];
    const own = ownMember(object, key) ?? slot(object, key, isRead) ?? accessors(object, key);
    // A lookup ends in the first object that has the property, also where its place there is not known.
    if (!own) return hasItself(object, key) ? undefined : asList(above(object, key, isRead));
    if (own.in === "built-in" || !isRead || !canLack(object, key)) return [own];
    const inherited = above(object, key, isRead);
    return inherited && [own, inherited];
  };

  /** The object that a primitive value of the type looks in first. */
  const prototypeOf = (type: string): AbstractObject | undefined => {
    const owner = PROTOTYPE_OWNERS[type];
    return owner === undefined ? undefined : oneObject(builtIns.prototype(owner));
  };

  /** A text has its length and its characters itself, and every primitive value what the prototypes of its kind have. */
  const inPrimitive = (type: string, key: string, isRead: boolean): readonly Found[] | undefined => {
    if (PROTOTYPE_OWNERS[type] === "String" && (key === LENGTH || isIndexName(key)))
      return [{ in: "element", at: "String" }];
    const first = prototypeOf(type);
    const rest = first && !first.isHandedOut ? settledPrototypes(first, key) : undefined;
    if (!first || !rest) return undefined;
    const holder = [first, ...rest].find((each) => each.offers(key));
    return asList(holder ? heldIn(holder, key, isRead) : ABSENT);
  };

  const placesOf = (type: Type, key: string, isRead: boolean): readonly Found[] | undefined =>
    typeof type === "string" ? inPrimitive(type, key, isRead) : inObject(type, key, isRead);

  /** Why nothing is known of the property `key` of a value that the access gets. */
  const whyUnknown = (type: Type, key: string): string =>
    typeof type === "string" ? `${type} without a place for ${key}` : forms.whyNoPlace(type);

  /** Whether code outside the file can have put what the file does not see on the object, or on one that it looks in. */
  const isBeyondFile = (object: AbstractObject): boolean =>
    [...object.chain()].some((each) => each.isHandedOut || each.prototypes.open !== undefined);

  const runsCode = (type: Type, key: string): boolean => {
    const first = typeof type === "string" ? prototypeOf(type) : type;
    return first !== undefined && (first.runsCode(key) || isBeyondFile(first));
  };

  return ({ types, open }, key, isRead) => {
    const present = [...types].filter((type) => !isNullish(type));
    const found: Found[] = [];
    const unknown = open ? [open.reason] : [];
    for (const type of present) {
      const places = placesOf(type, key, isRead);
      if (!places) unknown.push(whyUnknown(type, key));
      found.push(...(places ?? []).filter((place) => !found.some((each) => isSamePlace(each, place))));
    }
    return {
      found,
      unknown,
      mayBeNullish: open !== undefined || present.length < types.size,
      canRunCode: open !== undefined || present.some((type) => runsCode(type, key)),
    };
  };
}
