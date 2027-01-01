// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the analysis knows of all the objects that one place of a program makes, and of a value as a whole:
// the layouts and the proven arrays of the flow, and the objects that exist once.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import {
  isArray,
  isNullish,
  isPrimitive,
  type Known,
  only,
  PROTOTYPE_OWNERS,
} from "../../../src/ir/analysis/object-flow/known.ts";
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { onlyBuiltIn } from "../../../src/ir/analysis/object-flow/only-built-in.ts";
import { provenArrays } from "../../../src/ir/analysis/object-flow/proven-arrays.ts";
import { fieldNames, type SealedLayout, sealedLayouts } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import type { ts } from "../../../src/ts-api.ts";
import type { Answers, ObjectForm } from "./answers.mts";

export interface ObjectForms extends Pick<Answers, "typeOf" | "layoutOf"> {
  /** The names of one object that code outside the file does not get: each is a place of its own, whoever lists them. */
  namesOfOne(object: AbstractObject): readonly string[] | undefined;
  /** Why nothing is known of a property of the object: it has no form, or its form has no place for the key. */
  whyNoPlace(object: AbstractObject): string;
}

/** The kind of every object, beside those of the primitive values (`PROTOTYPE_OWNERS`). */
export const OBJECT_KIND = "Object";

/** What the code at the origin of an object makes of it, as `ProgramFlow.madeWith` names it. */
const ROLES = ["function", "prototype", "instance", "literal"] as const;

/** What an operation that takes a value as it is has to tell apart: the kinds of primitive value, and any object. */
const kindsOf = ({ types }: Known): string[] => {
  const present = [...types].filter((type) => !isNullish(type));
  return [...new Set(present.map((type) => (isPrimitive(type) ? PROTOTYPE_OWNERS[type]! : OBJECT_KIND)))];
};

/** Whether an array holds an object with the layout as a reference to it. */
export type IsReference = (object: AbstractObject, layout: SealedLayout) => unknown;

/**
 * `isVector`: as `sealedFacts` takes it. `isReference`: for every object with a layout, as nothing here decides how it
 * is held; the comparison with today's facts asks with their structs.
 */
export function objectForms(
  known: KnownTypes,
  isVector: (allocation: ts.NewExpression) => boolean,
  isReference: IsReference = () => true,
): ObjectForms {
  const { flow } = known;
  const values = provenArrays(known, isVector);
  const ofValues = sealedLayouts(known, values);
  // As in `sealedFacts` (#10837): which arrays hold references shows once the layouts are there, and leaves them as they are.
  const lists = provenArrays(known, isVector, (object) => {
    const layout = ofValues.ofInstance.get(object);
    return layout !== undefined && "fields" in layout && Boolean(isReference(object, layout));
  });
  const [arrays, layouts] = lists.haveReferences ? [lists, sealedLayouts(known, lists)] : [values, ofValues];

  const namesOfOne = (object: AbstractObject): readonly string[] | undefined =>
    object.origin.isOnlyOne() && !object.isHandedOut && !object.prototypes.open ? fieldNames(object) : undefined;

  const layoutOf = (object: AbstractObject): ObjectForm | undefined => {
    const path = onlyBuiltIn(only(object));
    if (object.isBuiltIn) return path === undefined ? undefined : { form: "built-in", path };
    const layout = layouts.ofInstance.get(object);
    if (layout && "fields" in layout) return { form: "fields", layout };
    const kind = arrays.kindOf(only(object));
    if (kind) return { form: "array", kind, object };
    return namesOfOne(object) && { form: "one", object };
  };

  const roleOf = (object: AbstractObject): string => {
    if (isArray(object)) return "array";
    return ROLES.find((role) => flow.madeWith(object, role) === object) ?? (object.isBuiltIn ? "built-in" : "object");
  };

  /** Undefined for an object that has a form. */
  const whyNoForm = (object: AbstractObject): string | undefined => {
    if (layoutOf(object)) return undefined;
    const layout = layouts.ofInstance.get(object);
    if (layout && "refused" in layout) return `refused: ${layout.refused}`;
    if (object.isHandedOut) return "code outside the file gets it";
    if (!object.origin.isOnlyOne()) return `${roleOf(object)} made more than once`;
    return `${roleOf(object)} with ${object.prototypes.open ? "a prototype from outside the file" : "unnamed properties"}`;
  };

  return {
    typeOf: (value) => ({ ...layouts.typeOfValue(value), kinds: kindsOf(value) }),
    layoutOf,
    namesOfOne,
    whyNoPlace: (object) => whyNoForm(object) ?? `${roleOf(object)} without a place for the key`,
  };
}
