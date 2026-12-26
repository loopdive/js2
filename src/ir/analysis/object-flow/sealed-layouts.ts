// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Which constructors make objects with fixed fields, and of which types: the facts for typed structs and direct
// calls, before anything is lowered. An object qualifies where the file names every use of its properties and no code
// outside the file gets it, so nothing can tell its fields from the properties of an ordinary object.
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, type Known, objectsOf } from "./known.js";
import { isOnlyInt32 } from "./numbers.js";
import { type AbstractObject, type OnlyAccessors } from "./objects.js";
import { canNameSlot } from "./slot-names.js";
import type { ProgramFlow } from "./program-flow.js";
import type { ArrayKind, ProvenArrays } from "./proven-arrays.js";

/** Which of null and undefined a value can be besides its type. */
type Nullable = "never" | "null" | "undefined" | "both";

/** `array`: one of `proven-arrays.ts`. */
export type FieldType = { readonly nullable: Nullable } & (
  | { readonly kind: "int32" | "number" | "boolean" | "string" | "dynamic" }
  | ({ readonly kind: "array" } & ArrayKind)
  | { readonly kind: "instance"; readonly layouts: readonly SealedLayout[] }
);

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
  /** What stands for the instances that have a layout. */
  readonly sealed: readonly AbstractObject[];
  /** The one function of the file that a call runs. */
  target(call: ts.CallExpression): ts.Node | undefined;
  /** The one function of the file that a call of `value` runs: no class, which only throws. */
  functionOf(value: Known): AbstractObject | undefined;
  typeOf(expression: ts.Expression): FieldType;
  typeOfValue(value: Known): FieldType;
}

/** Objects that the language makes with more than a prototype and properties. */
export const isPlainBelow = (object: AbstractObject): boolean =>
  [...object.chain()].every(
    (above) => !above.code && !above.isIterable && (!above.isBuiltIn || isObjectPrototype(above)),
  );

const isObjectPrototype = ({ origin }: AbstractObject): boolean => origin.at === "Object.prototype";

/** What the object can have itself: a store does not create a property where it always finds an accessor above. */
export const fieldNames = (object: AbstractObject): readonly string[] | undefined =>
  object.names()?.filter((name) => object.isDefined(name) || object.isFixed(name) || !accessorsAbove(object, name));

/** The accessors that every instance finds under `name` on its prototypes, and the prototype that has them. */
export function accessorsAbove(
  instance: AbstractObject,
  name: string,
): { readonly holder: AbstractObject; readonly accessors: OnlyAccessors } | undefined {
  const holder = settledPrototypes(instance)?.find((above) => above.offers(name));
  // What a class defines is there before the instances.
  const accessors = holder?.isDefinedForCertain(name) ? holder.onlyAccessors(name) : undefined;
  return accessors && { holder: holder!, accessors };
}

/** What every instance inherits from, the closest first, where it is the same for all and only the file's code changes it. */
export function settledPrototypes(instance: AbstractObject): readonly AbstractObject[] | undefined {
  const chain = [...instance.chain()];
  const above = chain.filter((object) => object !== instance);
  return instance.hasOneChain && above.every(({ isHandedOut, listed }) => !isHandedOut && !listed) ? above : undefined;
}

/** Why the fields of `object` are not fixed. */
function refusalOf(object: AbstractObject): string | undefined {
  if (object.isHandedOut) return "code outside the file gets it";
  if (object.listed) return object.listed.reason;
  const names = fieldNames(object);
  if (!names) return "properties that the file does not name";
  if (object.prototypes.open) return "unknown prototype";
  if (!isPlainBelow(object)) return "built-in parent";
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

  const typeOf = (value: Known): FieldType => {
    const present = [...value.types].filter((type) => !isNullish(type));
    const nullable = nullableOf(value);
    const dynamic: FieldType = { kind: "dynamic", nullable };
    if (value.open || present.length === 0) return dynamic;
    if (isOnlyInt32({ types: new Set(present) })) return { kind: "int32", nullable };
    if (present.every(isNumber)) return { kind: "number", nullable };
    const [first, ...others] = present;
    if (others.length === 0 && (first === "boolean" || first === "string")) return { kind: first, nullable };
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
    sealed: instances.filter((instance) => layout(instance) !== undefined),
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
    if (!hasRunFromOutside || flow.growth.count < SMALL) return true;
    const instances = instancesOf(flow);
    const possible = instances.filter((object) => refusalOf(object) === undefined);
    return instances.length === 0 || possible.length * 4 > instances.length;
  };
}

const instancesOf = (flow: ProgramFlow): AbstractObject[] =>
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
