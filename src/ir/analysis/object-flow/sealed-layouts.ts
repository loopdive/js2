// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Which constructors make objects with fixed fields, and of which types: the facts for typed structs and direct
// calls, before anything is lowered. An object qualifies where the file names every use of its properties and no code
// outside the file gets it, so nothing can tell its fields from the properties of an ordinary object.
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, isPlainText, type Known, objectsOf, withoutLeadingTexts } from "./known.js";
import { isOnlyInt32 } from "./numbers.js";
import { type AbstractObject, canNameSlot, isIndexName, type OnlyAccessors } from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";
import type { ArrayKind } from "./array-forms.js";
import type { ProvenArrays } from "./proven-arrays.js";

/** Which of null and undefined a value can be besides its type. */
type Nullable = "never" | Absence | "both";
export const ABSENCES = ["undefined", "null"] as const;
export type Absence = (typeof ABSENCES)[number];
export const canBe = (nullable: Nullable, which: Absence): boolean => nullable === which || nullable === "both";

/** `array`: one of `proven-arrays.ts`. */
export type FieldType = { readonly nullable: Nullable } & (
  | { readonly kind: "int32" | "number" | "boolean" | "character" | "string" | "dynamic" }
  | ({ readonly kind: "array" } & ArrayKind)
  | { readonly kind: "instance"; readonly layouts: readonly SealedLayout[] }
);

export const ANYTHING: FieldType = { kind: "dynamic", nullable: "both" };

export const holdsNumber = ({ kind }: FieldType): boolean => kind === "int32" || kind === "number";
/** Neither null nor undefined. */
export const isOnlyNumber = (type: FieldType): boolean => type.nullable === "never" && holdsNumber(type);
export const isOnlyText = ({ kind, nullable }: FieldType): boolean =>
  nullable === "never" && (kind === "string" || kind === "character");

export interface Field {
  readonly name: string;
  /** Holds what a read gives before the first store too. */
  readonly type: FieldType;
  /** A new object starts with what its prototype has under the name at that moment, or with undefined. */
  readonly isInherited: boolean;
}

export interface SealedLayout {
  /** The constructor function, the class or the object literal. */
  readonly declaration: ts.Node;
  readonly name: string;
  /** In the order of the stores. */
  readonly fields: readonly Field[];
}

export interface Refusal {
  readonly declaration: ts.Node;
  readonly name: string;
  readonly refused: string;
}

export interface SealedLayouts {
  /** One for each kind of instance, without literals; a function that a helper makes once per call can have several. */
  readonly all: readonly (SealedLayout | Refusal)[];
  /** The same, by what stands for the instances of a constructor, and that of each plain object literal. */
  readonly ofInstance: ReadonlyMap<AbstractObject, SealedLayout | Refusal>;
  /** The one function of the file that a call runs. */
  target(call: ts.CallExpression): ts.Node | undefined;
  /** The one function of the file that a call of `value` runs: no class, which only throws. */
  functionOf(value: Known): AbstractObject | undefined;
  typeOf(expression: ts.Expression): FieldType;
  typeOfValue(value: Known): FieldType;
}

/** The language makes some objects with more than a prototype and properties. The object neither is nor inherits from one. */
export const isPlainBelow = (object: AbstractObject): boolean =>
  [...object.chain()].every(
    (above) => !above.code && !above.isIterable && (!above.isBuiltIn || isObjectPrototype(above)),
  );

export const isObjectPrototype = ({ origin }: AbstractObject): boolean => origin.at === "Object.prototype";

/**
 * The names that the object can have itself besides those of elements: a store does not create a property where it always
 * finds an accessor above.
 */
export const fieldNames = (object: AbstractObject): readonly string[] | undefined =>
  object
    .namesBesideElements()
    ?.filter(
      (name) => !isIndexName(name) && (object.isDefined(name) || object.isFixed(name) || !accessorsAbove(object, name)),
    );

/** (#10751) The names under which a read finds more than the prototypes alone tell: fields, and accessors that get the object. */
export const ownNames = (object: AbstractObject): readonly string[] => [
  ...new Set([...(fieldNames(object) ?? []), ...[...object.chain()].flatMap((above) => [...above.accessorNames()])]),
];

/** The accessors that every instance finds under `name` on its prototypes from the start. */
export function accessorsAbove(instance: AbstractObject, name: string): OnlyAccessors | undefined {
  const holder = settledPrototypes(instance, name)?.find((above) => above.offers(name));
  return holder?.isDefinedBefore(name, instance.born) ? holder.onlyAccessors(name) : undefined;
}

/**
 * The prototypes on which every instance looks for `key`, the closest first: always the same ones, which only the file's
 * code changes, and none deletes it.
 */
export function settledPrototypes(instance: AbstractObject, key: string): readonly AbstractObject[] | undefined {
  const [, ...above] = instance.chain();
  return instance.hasOneChain && above.every((each) => !each.isHandedOut && !each.listed && !each.isRemoved(key))
    ? above
    : undefined;
}

/** (#10187) Whether a store that spells no field can mean `name`, or `name` is that of an element. */
export const isBesideFields = (object: AbstractObject, name: string): boolean =>
  isIndexName(name) || object.isIndexedUnder(name);

/** Whether an accessor of a prototype can run where the file reads or stores an element. */
const runsForElements = (object: AbstractObject): boolean =>
  [...object.chain()].some((above) => [...above.accessorNames()].some((name) => isBesideFields(object, name)));

/** The property that tells the object with the elements of a struct from a prototype (`indexed-instances.ts`). */
export const HOLDS_ELEMENTS = "#elements";

/** Whether the file stores elements in the object, one of whose prototypes has such a property by chance. */
const looksLikeHolder = (object: AbstractObject): boolean =>
  (object.names()?.some(isIndexName) ?? true) && [...object.chain()].some((above) => above.offers(HOLDS_ELEMENTS));

/** Why the fields of `object` are not fixed. */
function refusalOf(object: AbstractObject): string | undefined {
  if (object.isHandedOut) return "code outside the file gets it";
  const names = fieldNames(object);
  if (object.listed && !(names && object.tellsElementsFrom(names))) return object.listed.reason;
  if (!names) return "properties that the file does not name";
  if (object.prototypes.open) return "unknown prototype";
  if (!isPlainBelow(object)) return "built-in parent";
  if (runsForElements(object)) return "accessor of an element";
  if (looksLikeHolder(object)) return `\`${HOLDS_ELEMENTS}\` in a prototype`;
  const fixed = names.find((name) => object.isFixed(name) && !object.isDefinedOnce(name));
  if (fixed) return `\`${fixed}\` is not a plain field`;
  const changed = names.find((name) => inheritedFrom(object, name).some((above) => canChange(above, name, object)));
  return changed && `\`${changed}\` can change in the prototype`;
}

const inheritedFrom = (object: AbstractObject, name: string): AbstractObject[] =>
  [...object.chain()].filter((above) => above !== object && above.offers(name));

/**
 * An object can tell a field that it has from the start from one that only its prototype has. The latter starts with what
 * it inherits, so that has to stay as it was when the object was made.
 */
const canChange = (above: AbstractObject, name: string, object: AbstractObject): boolean =>
  above.isFixed(name) ||
  above.listed !== undefined ||
  above.isHandedOut ||
  (!object.isAlways(name) && (above.lastStore(name) >= object.born || above.isRemoved(name) || !object.hasOneChain));

export function sealedLayouts(known: KnownTypes, arrays?: Pick<ProvenArrays, "kindOf">): SealedLayouts {
  const { flow } = known;
  const layouts = new Map<AbstractObject, SealedLayout | Refusal>();
  const instances = instancesOf(flow);
  const literals = literalsOf(flow);

  const layout = (object: AbstractObject): SealedLayout | undefined => {
    const found = layouts.get(object);
    return found && "fields" in found ? found : undefined;
  };

  const typeOf = (given: Known): FieldType => {
    const value = withoutLeadingTexts(given);
    const present = [...value.types].filter((type) => !isNullish(type));
    const nullable = nullableOf(value);
    const dynamic: FieldType = { kind: "dynamic", nullable };
    if (value.open || present.length === 0) return dynamic;
    if (isOnlyInt32({ types: new Set(present) })) return { kind: "int32", nullable };
    if (present.every(isNumber)) return { kind: "number", nullable };
    if (present.every((type) => type === "character")) return { kind: "character", nullable };
    if (present.every(isPlainText)) return { kind: "string", nullable };
    if (present.every((type) => type === "boolean")) return { kind: "boolean", nullable };
    const array = arrays?.kindOf(value);
    if (array) return { kind: "array", ...array, nullable };
    const held = objectsOf({ types: new Set(present) }).map(layout);
    const isSealed = held.length === present.length && held.every((each) => each !== undefined);
    return isSealed ? { kind: "instance", nullable, layouts: held } : dynamic;
  };

  // The types refer to each other's layouts, so each layout exists before its fields.
  const pending: (() => void)[] = [];
  for (const object of [...instances, ...literals]) {
    const { name } = object;
    const declaration = object.origin.at as ts.Node;
    const refused = refusalOf(object);
    if (refused) {
      layouts.set(object, { declaration, name, refused });
      continue;
    }
    const fields: Field[] = [];
    layouts.set(object, { declaration, name, fields });
    pending.push(() => {
      for (const field of fieldNames(object)!) {
        const isInherited = !object.isAlways(field) && inheritedFrom(object, field).length > 0;
        const value = isInherited ? flow.read({ types: new Set([object]) }, field, declaration) : object.own(field);
        fields.push({ name: field, type: typeOf(value), isInherited });
      }
    });
  }
  for (const fill of pending) fill();

  const functionOf = (callee: Known): AbstractObject | undefined => {
    const fn = callee.open || callee.types.size !== 1 ? undefined : objectsOf(callee)[0];
    // The iterator of a generator function comes from there too, with methods of its own.
    const isDeclared = fn && !fn.isBuiltIn && !fn.code?.isClass && flow.madeWith(fn, "function") === fn;
    return isDeclared ? fn : undefined;
  };
  return {
    all: instances.map((instance) => layouts.get(instance)!),
    ofInstance: layouts,
    target: ({ expression }) => functionOf(known.expression(expression))?.origin.at as ts.Node | undefined,
    functionOf,
    typeOf: (expression) => typeOf(known.expression(expression)),
    typeOfValue: typeOf,
  };
}

/** The values that the analysis has found in a program after about a second. */
const SMALL = 10_000;

/** Several times what the largest programs measured take, so that no program can keep the compiler busy for ever. */
const MOST_ROUNDS = 200;

/**
 * Whether going on with an unfinished analysis can give enough layouts: not where three quarters of the constructors of
 * a large program are refused already, since the sites of the others then mix with ordinary objects.
 */
export function whileLayoutsArePossible(): (flow: ProgramFlow, hasRunFromOutside: boolean) => boolean {
  let rounds = 0;
  return (flow, hasRunFromOutside) => {
    if (++rounds > MOST_ROUNDS) return false;
    if (!hasRunFromOutside || flow.growth.values < SMALL) return true;
    const instances = instancesOf(flow);
    const possible = instances.filter((object) => refusalOf(object) === undefined);
    return instances.length === 0 || possible.length * 4 > instances.length;
  };
}

/** What the constructors of the program make, one for each kind. */
export const instancesOf = (flow: ProgramFlow): AbstractObject[] =>
  [...flow.objects()].filter((object) => flow.madeWith(object, "instance") === object);

/** The objects of literals that name their properties and give each a value, once. */
const literalsOf = (flow: ProgramFlow): AbstractObject[] =>
  [...flow.objects()].filter(({ origin: { at } }) => typeof at !== "string" && isPlainLiteral(at));

/** Whether the literal only gives values to properties that it names, each once. */
export function isPlainLiteral(node: ts.Node): node is ts.ObjectLiteralExpression {
  if (!api.isObjectLiteralExpression(node)) return false;
  const names = node.properties.map((property) => {
    const isValue = api.isPropertyAssignment(property) || api.isShorthandPropertyAssignment(property);
    const { name } = property;
    return isValue && name && (api.isIdentifier(name) || api.isStringLiteral(name)) ? name.text : undefined;
  });
  return names.every((name) => name !== undefined && canNameSlot(name)) && new Set(names).size === names.length;
}

function nullableOf({ types, open }: Known): Nullable {
  if (open) return "both";
  const [isNull, isUndefined] = [types.has("null"), types.has("undefined")];
  if (isNull && isUndefined) return "both";
  return isNull ? "null" : isUndefined ? "undefined" : "never";
}
