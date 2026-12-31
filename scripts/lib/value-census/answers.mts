// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Prototype of the one source of knowledge about values (#10773): the four questions that code asks of the
// analysis of a program, answered from the object flow alone. Nothing here decides how a value is held: an object with
// fixed fields is no struct yet, and one that exists once is no global. `sealed-facts.ts` answers the same questions
// today, but only for the instances that it has decided to hold as structs.
import type { ArrayKind } from "../../../src/ir/analysis/object-flow/array-forms.ts";
import { engineProperty } from "../../../src/ir/analysis/object-flow/engine-properties.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { isArray, isNullish, type Known, only, PROTOTYPE_OWNERS } from "../../../src/ir/analysis/object-flow/known.ts";
import { type AbstractObject, INDEX, isIndexName, oneObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { provenArrays } from "../../../src/ir/analysis/object-flow/proven-arrays.ts";
import {
  accessorsAbove,
  type FieldType,
  fieldNames,
  type SealedLayout,
  sealedLayouts,
  settledPrototypes,
} from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { spelledKey } from "../../../src/ir/classes/general-uses.ts";
import { inheritedValue } from "../../../src/ir/classes/sealed-constructors.ts";
import { type SealedInstanceTest, sealedInstanceTests } from "../../../src/ir/classes/sealed-instance-tests.ts";
import type { Access } from "../../../src/ir/classes/sealed-places.ts";
import { ts } from "../../../src/ts-api.ts";

/** What is known of every object that one place of the program makes. */
export type ObjectForm =
  | { readonly form: "fields"; readonly layout: SealedLayout }
  /** The place runs once, and the file names every property that its object can have. */
  | { readonly form: "one"; readonly object: AbstractObject; readonly names: readonly string[] }
  | { readonly form: "array"; readonly kind: ArrayKind }
  | { readonly form: "built-in"; readonly path: string };

/**
 * Where an access finds its property, for one kind of value that reaches it. `at` tells two such places apart: the
 * layout with the field, the one object with the property or with its accessors, the prototype that every such value
 * finds it on for good (or none that has it), the kind of array or text, and the path of a member of the language.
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
}

export interface Targets {
  /** The functions that the call can run and that the analysis tells from all others: of the file or of the language. */
  readonly functions: readonly AbstractObject[];
  /** Whether the callee can also be a function that nothing names: one of many that an object stands for, or unknown. */
  readonly hasUnnamed: boolean;
  /** Whether the callee can be a value that a call throws for. */
  readonly mayThrow: boolean;
}

export interface Answers {
  /** The names that the access can mean, with one for all elements; undefined where the file does not spell them all. */
  keysOf(access: Access): readonly string[] | undefined;
  typeOf(value: Known): FieldType;
  layoutOf(object: AbstractObject): ObjectForm | undefined;
  /** Why an object has no form; undefined for one that has. */
  whyNoForm(object: AbstractObject): string | undefined;
  /** `isRead`: not only a store. */
  accessOf(receiver: Known, key: string, isRead: boolean): AccessAnswer;
  targetsOf(callee: Known, isNew: boolean): Targets;
  /** As the facts of today answer it, with every object that has a form in place of the instances of a struct. */
  instanceTest(test: ts.BinaryExpression): SealedInstanceTest<ObjectForm> | undefined;
}

/** The name that stands for the index of any element. */
export const ANY_ELEMENT = "0";
/** What a text and an array have themselves. */
const LENGTH = "length";
/** No object that the value looks in has the property, so a read gives undefined. */
const ABSENT: Found = { in: "prototype", at: "absent" };

const listed = (found: Found | undefined): readonly Found[] | undefined => found && [found];

/** What the code at the origin of an object makes of it, as `ProgramFlow.madeWith` names it. */
const ROLES = ["function", "prototype", "instance", "literal"] as const;
/** Stands for a function that the analysis cannot tell from others. */
const UNNAMED = Symbol("unnamed");

/** `isVector`: as `sealedFacts` takes it; a program whose objects can have no layout has none. */
export function answersOf(
  known: KnownTypes,
  isVector: (allocation: ts.NewExpression) => boolean = () => false,
): Answers {
  const { flow } = known;
  const arrays = provenArrays(known, isVector);
  const layouts = sealedLayouts(known, arrays);

  /** The names of one object that code outside the file does not get: each is a place of its own, whoever lists them. */
  const namesOfOne = (object: AbstractObject): readonly string[] | undefined =>
    object.origin.isOnlyOne() && !object.isHandedOut && !object.prototypes.open ? fieldNames(object) : undefined;

  const layoutOf = (object: AbstractObject): ObjectForm | undefined => {
    const { at } = object.origin;
    if (object.isBuiltIn)
      return typeof at === "string" && !object.isOneOfMany ? { form: "built-in", path: at } : undefined;
    const layout = layouts.ofInstance.get(object);
    if (layout && "fields" in layout) return { form: "fields", layout };
    const kind = arrays.kindOf(only(object));
    if (kind) return { form: "array", kind };
    const names = namesOfOne(object);
    return names && { form: "one", object, names };
  };

  /** The language's own member of a built-in object, where no code of the program can have changed it. */
  const ownMember = (object: AbstractObject, key: string): Found | undefined => {
    const form = layoutOf(object);
    const isKept =
      form?.form === "built-in" &&
      engineProperty(form.path, key) !== undefined &&
      flow.builtIns.keepsMethods(form.path, [key]);
    return isKept ? { in: "built-in", at: `${form.path}.${key}` } : undefined;
  };

  /** The property of the one object itself, where it is a plain one. */
  const slotIn = (object: AbstractObject, key: string): Found | undefined => {
    const isPlain =
      !object.runsCode(key) && !object.isRemoved(key) && (!object.isFixed(key) || object.isDefinedOnce(key));
    return namesOfOne(object)?.includes(key) && isPlain ? { in: "slot", at: object } : undefined;
  };

  /** Whether a read can come before the object has the property itself, and then finds what is above. */
  const canLack = (object: AbstractObject, key: string): boolean => {
    const [, ...parents] = object.chain();
    return !object.isAlways(key) && parents.some((each) => each.offers(key));
  };

  /** The place of a property in the object that a lookup finds it in. */
  const heldIn = (holder: AbstractObject, key: string): Found | undefined =>
    ownMember(holder, key) ?? (canLack(holder, key) ? undefined : slotIn(holder, key));

  /** What the object finds above itself: accessors, one value for good, or the property of one object. */
  const above = (object: AbstractObject, key: string): Found | undefined => {
    const holder = settledPrototypes(object, key)?.find((each) => each.offers(key));
    if (holder && accessorsAbove(object, key)) return { in: "accessor", at: holder };
    const member = holder && ownMember(holder, key);
    if (member || !inheritedValue(object, key, known)) return member ?? (holder && heldIn(holder, key));
    return holder ? { in: "prototype", at: holder } : ABSENT;
  };

  /** Undefined where the property has no known place. A read of one object's property can also find what is above. */
  const foundIn = (object: AbstractObject, key: string, isRead: boolean): readonly Found[] | undefined => {
    const form = layoutOf(object);
    if (!form) return undefined;
    if (form.form === "array" && (isIndexName(key) || key === LENGTH)) return [{ in: "element", at: form.kind }];
    if (form.form === "fields" && form.layout.fields.some(({ name }) => name === key))
      return [{ in: "field", at: form.layout }];
    const own = ownMember(object, key) ?? slotIn(object, key);
    if (!own) return listed(above(object, key));
    if (own.in === "built-in" || !isRead || !canLack(object, key)) return [own];
    const inherited = above(object, key);
    return inherited && [own, inherited];
  };

  /** A text has its length and its characters itself, and every primitive value what the prototypes of its kind have. */
  const foundInPrimitive = (type: string, key: string): readonly Found[] | undefined => {
    const owner = PROTOTYPE_OWNERS[type];
    if (owner === "String" && (key === LENGTH || isIndexName(key))) return [{ in: "element", at: owner }];
    const first = owner === undefined ? undefined : oneObject(flow.builtIns.prototype(owner));
    const rest = first && !first.isHandedOut ? settledPrototypes(first, key) : undefined;
    if (!first || !rest) return undefined;
    const holder = [first, ...rest].find((each) => each.offers(key));
    return listed(holder ? heldIn(holder, key) : ABSENT);
  };

  const roleOf = (object: AbstractObject): string => {
    if (isArray(object)) return "array";
    return ROLES.find((role) => flow.madeWith(object, role) === object) ?? (object.isBuiltIn ? "built-in" : "object");
  };

  const whyNoForm = (object: AbstractObject): string | undefined => {
    if (layoutOf(object)) return undefined;
    const layout = layouts.ofInstance.get(object);
    if (layout && "refused" in layout) return `refused: ${layout.refused}`;
    if (object.isHandedOut) return "code outside the file gets it";
    return `${roleOf(object)} ${object.origin.isOnlyOne() ? "with unnamed properties" : "made more than once"}`;
  };

  /** Why nothing is known of the property `key` of a value that the access gets. */
  const whyUnknown = (type: AbstractObject | string, key: string): string =>
    typeof type === "string"
      ? `${type} without a place for ${key}`
      : (whyNoForm(type) ?? `${roleOf(type)} without a place for the key`);

  const accessOf = ({ types, open }: Known, key: string, isRead: boolean): AccessAnswer => {
    const present = [...types].filter((type) => !isNullish(type));
    const found = new Map<Found["at"], Found>();
    const unknown = open ? [open.reason] : [];
    for (const type of present) {
      const places = typeof type === "string" ? foundInPrimitive(type, key) : foundIn(type, key, isRead);
      if (!places) unknown.push(whyUnknown(type, key));
      for (const place of places ?? []) found.set(place.at, place);
    }
    return { found: [...found.values()], unknown, mayBeNullish: open !== undefined || present.length < types.size };
  };

  /** What a call of the object runs: itself where it is one function, and nothing where the call throws. */
  const targetOf = (fn: AbstractObject, isNew: boolean): AbstractObject | typeof UNNAMED | undefined => {
    const { code, origin } = fn;
    const canRun = code && (isNew ? code.construct !== undefined || code.create !== undefined : !code.isClass);
    if (!canRun) return undefined;
    const isOne = fn.isBuiltIn
      ? typeof origin.at === "string" && !fn.isOneOfMany
      : flow.madeWith(fn, "function") === fn;
    return isOne ? fn : UNNAMED;
  };

  const targetsOf = ({ types, open }: Known, isNew: boolean): Targets => {
    const targets = [...types].map((type) => (typeof type === "string" ? undefined : targetOf(type, isNew)));
    return {
      functions: targets.filter((target) => target !== undefined && target !== UNNAMED),
      hasUnnamed: open !== undefined || targets.includes(UNNAMED),
      mayThrow: open !== undefined || targets.includes(undefined),
    };
  };

  const keysOf = (access: Access): readonly string[] | undefined => {
    const spelled = spelledKey(access);
    if (spelled !== undefined || !ts.isElementAccessExpression(access))
      return spelled === undefined ? undefined : [spelled];
    const names = known.keysOf(access).map((key) => (key === INDEX ? ANY_ELEMENT : key));
    return names.every((name) => typeof name === "string") ? [...new Set(names)] : undefined;
  };

  const instanceTest = sealedInstanceTests(known, { of: layoutOf });

  return { keysOf, typeOf: layouts.typeOfValue, layoutOf, whyNoForm, accessOf, targetsOf, instanceTest };
}
