// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Prototype of the one source of knowledge about values (#10773): the four questions that code asks of the
// analysis of a program, answered from the object flow alone. Nothing here decides how a value is held: an object with
// fixed fields is no struct yet, and one that exists once is no global. `sealed-facts.ts` answers the same questions
// today, but only for the instances that it has decided to hold as structs.
import type { ArrayKind } from "../../../src/ir/analysis/object-flow/array-forms.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import type { Known } from "../../../src/ir/analysis/object-flow/known.ts";
import { type AbstractObject, INDEX } from "../../../src/ir/analysis/object-flow/objects.ts";
import type { FieldType, SealedLayout } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import type { Access } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { spelledKey } from "../../../src/ir/classes/general-uses.ts";
import { type SealedInstanceTest, sealedInstanceTests } from "../../../src/ir/classes/sealed-instance-tests.ts";
import { ts } from "../../../src/ts-api.ts";
import { callTargets } from "./call-targets.mts";
import { type IsReference, objectForms } from "./object-forms.mts";
import { propertyPlaces } from "./property-places.mts";

/** What is known of every object that one place of the program makes. */
export type ObjectForm =
  | { readonly form: "fields"; readonly layout: SealedLayout }
  /** The place runs once, and the file names every property that its object can have. */
  | { readonly form: "one"; readonly object: AbstractObject }
  /** `object`: the one of the analysis that stands for the arrays of the place. */
  | { readonly form: "array"; readonly kind: ArrayKind; readonly object: AbstractObject }
  | { readonly form: "built-in"; readonly path: string };

/**
 * Where an access finds its property, for one kind of value that reaches it. `at` tells two such places apart: the
 * layout with the field, the one object with the property or with its accessors, the prototype that every such value
 * finds it on for good (or none that has it), the kind of array or text, and the path of a member of the language.
 * A `slot` is the place of the object's own plain property, for the object and for every value that looks in it: a
 * read finds the property there, or nothing while the object does not have it.
 */
export type Found =
  | { readonly in: "field"; readonly at: SealedLayout }
  | { readonly in: "slot" | "accessor"; readonly at: AbstractObject }
  | { readonly in: "prototype"; readonly at: AbstractObject | "absent" }
  | { readonly in: "element"; readonly at: ArrayKind | "String" }
  | { readonly in: "built-in"; readonly at: string };

export interface AccessAnswer {
  /** The places that the access can find the property in, over all that reaches it but null and undefined. */
  readonly found: readonly Found[];
  /** Why the property has no known place, for each kind of value that reaches the access without one. */
  readonly unknown: readonly string[];
  readonly mayBeNullish: boolean;
  /**
   * Whether the access can run code, so that it is more than a look at a place: an accessor of the file, or whatever
   * code outside the file has put on an object that it gets, or above one whose prototype comes from it.
   */
  readonly canRunCode: boolean;
}

export interface Targets {
  /** The functions that the call can run and that the analysis tells from all others: of the file or of the language. */
  readonly functions: readonly AbstractObject[];
  /** Whether the callee can also be a function that nothing names: one of many that an object stands for, or unknown. */
  readonly hasUnnamed: boolean;
  /** Whether the callee can be a value that a call throws for. */
  readonly mayThrow: boolean;
}

/**
 * What is known at an `instanceof`, as the facts of today know it (`sealedInstanceTests`), with every object that has a
 * form in place of the instances of a struct. Which test tells those that pass from the rest is for whoever lowers it
 * to decide, and no part of the answer.
 */
export type InstanceAnswer = Omit<SealedInstanceTest<ObjectForm>, "areAllStructs">;

/** `kinds`: the prototypes that own what a value of the type has, with `Object` for every object; none for null and undefined. */
export type ValueType = FieldType & { readonly kinds: readonly string[] };

export interface Answers {
  /** The names that the access can mean, with one for all elements; undefined where the file does not spell them all. */
  keysOf(access: Access): readonly string[] | undefined;
  typeOf(value: Known): ValueType;
  layoutOf(object: AbstractObject): ObjectForm | undefined;
  /** `isRead`: not only a store. */
  accessOf(receiver: Known, key: string, isRead: boolean): AccessAnswer;
  targetsOf(callee: Known, isNew: boolean): Targets;
  instanceTest(test: ts.BinaryExpression): InstanceAnswer | undefined;
}

/** The name that stands for the index of any element. */
export const ANY_ELEMENT = "0";

/**
 * `namesOf` (`general-uses.ts`) reads the same spelling, and refuses what has an answer here: a key that is an index,
 * which gets the one name of all elements, and a key that no value reaches, which is an access that never runs.
 */
const keysOf =
  (known: KnownTypes) =>
  (access: Access): readonly string[] | undefined => {
    const spelled = spelledKey(access);
    if (spelled !== undefined || !ts.isElementAccessExpression(access))
      return spelled === undefined ? undefined : [spelled];
    const names = known.keysOf(access).map((key) => (key === INDEX ? ANY_ELEMENT : key));
    return names.every((name) => typeof name === "string") ? [...new Set(names)] : undefined;
  };

/** `isVector`, `isReference`: as `objectForms` takes them. */
export function answersOf(
  known: KnownTypes,
  isVector: (allocation: ts.NewExpression) => boolean,
  isReference?: IsReference,
): Answers {
  const forms = objectForms(known, isVector, isReference);
  return {
    keysOf: keysOf(known),
    typeOf: forms.typeOf,
    layoutOf: forms.layoutOf,
    accessOf: propertyPlaces(known, forms),
    targetsOf: callTargets(known),
    instanceTest: sealedInstanceTests(known, { of: forms.layoutOf }),
  };
}
