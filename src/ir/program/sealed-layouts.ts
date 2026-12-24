// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Which constructors make objects with fixed fields, and of which types: the facts for typed structs and direct
// calls, before anything is lowered. An object qualifies where the file names every use of its properties and no code
// outside the file gets it, so nothing can tell its fields from the properties of an ordinary object.
import type ts from "typescript";
import { ts as api } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, isNumber, type Known, objectsOf } from "../analysis/object-flow/known.js";
import { isOnlyInt32 } from "../analysis/object-flow/numbers.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { ProgramFlow } from "../analysis/object-flow/program-flow.js";

/** Which of null and undefined a value can be besides its type. */
type Nullable = "never" | "null" | "undefined" | "both";

export type FieldType = { readonly nullable: Nullable } & (
  | { readonly kind: "int32" | "number" | "boolean" | "string" | "dynamic" }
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
  /** The constructor function or the class. */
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
  /** One for each kind of object; a function that a helper makes once per call can have several. */
  readonly all: readonly (SealedLayout | Refusal)[];
  /** What a constructor makes, where it is one kind of object. */
  layoutOf(declaration: ts.Node): SealedLayout | Refusal | undefined;
  /** The one layout of the object of a member access, or of what `new` makes; the object can be nullish. */
  receiver(node: ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.NewExpression): SealedLayout | undefined;
  /** The one function of the file that a call runs. */
  target(call: ts.CallExpression): ts.Node | undefined;
  typeOf(expression: ts.Expression): FieldType;
}

/** Objects that the language makes with more than a prototype and properties. */
const isPlainBelow = (object: AbstractObject): boolean =>
  [...object.chain()].every(
    (above) => !above.code && !above.isIterable && (!above.isBuiltIn || isObjectPrototype(above)),
  );

const isObjectPrototype = ({ origin }: AbstractObject): boolean => origin.at === "Object.prototype";

/** Why the fields of `object` are not fixed. */
function refusalOf(object: AbstractObject): string | undefined {
  if (object.isHandedOut) return "code outside the file gets it";
  if (object.listed) return object.listed.reason;
  const names = object.names();
  if (!names) return "properties that the file does not name";
  if (object.prototypes.open) return "unknown prototype";
  if (!isPlainBelow(object)) return "built-in parent";
  const fixed = names.find((name) => object.isFixed(name));
  if (fixed) return `\`${fixed}\` is not a plain field`;
  const changed = names.find((name) => inheritedFrom(object, name).some((above) => canChange(above, name, object)));
  return changed && `\`${changed}\` can change in the prototype`;
}

const inheritedFrom = (object: AbstractObject, name: string): AbstractObject[] =>
  [...object.chain()].filter((above) => above !== object && above.offers(name));

/** An object can tell a field that it has from the start from one that only its prototype has. */
const canChange = (above: AbstractObject, name: string, object: AbstractObject): boolean =>
  above.isFixed(name) ||
  above.listed !== undefined ||
  above.isHandedOut ||
  (!object.isAlways(name) && above.lastStore(name) >= object.born);

export function sealedLayouts(known: KnownTypes): SealedLayouts {
  const { flow } = known;
  const layouts = new Map<AbstractObject, SealedLayout | Refusal>();
  const instances = instancesOf(flow);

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
    const held = objectsOf({ types: new Set(present) }).map(layout);
    const isSealed = held.length === present.length && held.every((each) => each !== undefined);
    return isSealed ? { kind: "instance", nullable, layouts: held } : dynamic;
  };

  // The types refer to each other's layouts, so each layout exists before its fields.
  const pending: (() => void)[] = [];
  for (const object of instances) {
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
      for (const field of object.names()!) {
        const isInherited = !object.isAlways(field) && inheritedFrom(object, field).length > 0;
        const value = isInherited ? flow.read({ types: new Set([object]) }, field, declaration) : object.own(field);
        fields.push({ name: field, type: typeOf(value), isInherited });
      }
    });
  }
  for (const fill of pending) fill();

  const all = [...layouts.values()];
  const only = <T>(items: readonly T[]): T | undefined => (items.length === 1 ? items[0] : undefined);
  return {
    all,
    layoutOf: (declaration) => only(all.filter((layout) => layout.declaration === declaration)),
    receiver: (node) => {
      const type = typeOf(known.expression(api.isNewExpression(node) ? node : node.expression));
      return type.kind === "instance" ? only(type.layouts) : undefined;
    },
    target: ({ expression }) => {
      const callee = known.expression(expression);
      const fn = callee.open || callee.types.size !== 1 ? undefined : objectsOf(callee)[0];
      return fn?.code && typeof fn.origin.at !== "string" && api.isFunctionLike(fn.origin.at)
        ? fn.origin.at
        : undefined;
    },
    typeOf: (expression) => typeOf(known.expression(expression)),
  };
}

const instancesOf = (flow: ProgramFlow): AbstractObject[] =>
  [...flow.objects()].filter((object) => flow.madeWith(object, "instance") === object);

function nullableOf({ types }: Known): Nullable {
  const [isNull, isUndefined] = [types.has("null"), types.has("undefined")];
  if (isNull && isUndefined) return "both";
  return isNull ? "null" : isUndefined ? "undefined" : "never";
}
