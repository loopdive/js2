// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What an assignment can write: a variable, an element of a list, a field of an instance. */
import type { PythonBody, PythonValue } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { isDict } from "./dictionaries.js";
import { indexed, indexType, storeElement, unpacked } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { readField, writeField } from "./instances.js";
import { boxed } from "./objects/conversions.js";
import { withoutNothing } from "./optionals.js";
import { typedOr } from "./objects/fallback.js";
import { shortInteger } from "./objects/integer-values.js";
import { item, setItem, unpacked as partsOfObject } from "./objects/operations.js";
import { foundAt, hasOpenPlaces, placed } from "./places.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";
import { isList, OBJECT, type ValueType } from "./types.js";
import { adapted, isAny } from "./unions.js";

/** A target whose parts are evaluated. */
export interface Target {
  read(): PythonValue;
  write(value: PythonValue): void;
}

/** `once`: the assignment reaches every use of a variable if it is the only one. */
export function targetOf(body: PythonBody, target: Expression, once: boolean): Target {
  switch (target.kind) {
    case "name":
      return {
        read: () => body.read(target.name, target),
        write: (value) => body.assign(target.name, value, target, once),
      };
    case "index": {
      const object = body.value(target.object);
      const index = body.value(target.index, indexType(object.type));
      return {
        read: () => indexed(body, object, index, target),
        write: (value) => storeElement(body, object, index, value, target),
      };
    }
    case "attribute": {
      const { name } = target;
      const own = body.unfinished(target.object);
      if (own)
        return {
          read: () => body.value(target),
          write: (value) => {
            const { initialization, self } = own;
            const { type } = initialization;
            if (!type.knows(name)) defineField(type, name, value.type, target);
            storeField(body, self, name, value, target, true);
            body.bind(initialization.keyOf(name));
          },
        };
      const object = body.value(target.object);
      return {
        read: () => readField(body, object, name, target),
        write: (value) => storeField(body, object, name, value, target),
      };
    }
    default:
      return refuse("only a name, an element or a field can be assigned", target);
  }
}

/** The same for a target that takes an object, also where `targetOf` knows a type for its container. */
export function objectTargetOf(body: PythonBody, target: Expression): Target {
  if (target.kind !== "index") return targetOf(body, target, false);
  const object = body.value(target.object, OBJECT);
  const index = body.value(target.index, OBJECT);
  return { read: () => item(body, object, index), write: (value) => setItem(body, object, index, value) };
}

/** Let the class have the field that `__init__` assigns a value of the type `first` to at `at`. */
function defineField(type: InstanceType, name: string, first: ValueType, at: Node): void {
  if (hasOpenPlaces(type.module)) type.defineOpenField(name, foundAt(type.module, at) ?? first, at);
  else type.defineField(name, first, at);
}

function storeField(
  body: PythonBody,
  object: PythonValue,
  name: string,
  value: PythonValue,
  at: Expression,
  isOwn = false,
): void {
  writeField(body, object, name, fieldValue(body, object.type, name, value), at, isOwn);
}

function fieldValue(body: PythonBody, owner: ValueType, name: string, value: PythonValue): PythonValue {
  if (!isInstance(owner)) return value;
  const type = owner.field(name);
  if (!type) return value;
  const place = owner.placeOf(name);
  if (place) return placed(body, value, type, place);
  return adapted(body, type === "int" ? shortInteger(body, value) : value, type);
}

/** Whether `target` is a field that takes any value, since the program does not declare it. */
export function isOpenField(body: PythonBody, target: Expression): boolean {
  if (target.kind !== "attribute") return false;
  const { type } = body.unfinished(target.object)?.initialization ?? {};
  if (type && !type.knows(target.name)) return hasOpenPlaces(type.module);
  const owner = targetType(body, target.object);
  return owner !== undefined && isInstance(owner) && owner.placeOf(target.name) !== undefined;
}

/** The type of what `target` holds, without evaluating it; undefined if that is not known yet. */
export function targetType(body: PythonBody, target: Expression): ValueType | undefined {
  if (target.kind === "name") return body.typeOf(target.name);
  if (target.kind !== "index" && target.kind !== "attribute") return undefined;
  const { object: of } = target;
  const held = of.kind === "name" ? body.knownType(of.name) : targetType(body, of);
  const object = held && withoutNothing(held);
  if (!object || object === OBJECT) return object;
  if (target.kind === "index" && isAny(object)) return body.module.any;
  if (target.kind === "index") return isList(object) ? object.element : isDict(object) ? object.value : undefined;
  return isInstance(object) ? object.field(target.name) : undefined;
}

/** Whether `target` is a field of an object of TypeScript. */
export function isForeignField(body: PythonBody, target: Expression): boolean {
  const object = target.kind === "attribute" ? targetType(body, target.object) : undefined;
  return object !== undefined && isInstance(object) && object.isForeign;
}

export const isPattern = (target: Expression): target is ExpressionOf<"tuple" | "list"> =>
  target.kind === "tuple" || target.kind === "list";

/** Assign `value` to `target`, which can have parts that take its elements. */
export function store(body: PythonBody, target: Expression, value: PythonValue, once: boolean): void {
  if (!isPattern(target)) {
    typedOr(
      body,
      target,
      () => targetOf(body, target, once).write(value),
      () => objectTargetOf(body, target).write(boxed(body, value, target)),
    );
    return;
  }
  const { elements } = target;
  const values = typedOr(
    body,
    target,
    () => unpacked(body, value, elements.length, target),
    () => partsOfObject(body, boxed(body, value, target), elements.length, target),
  );
  elements.forEach((each, index) => store(body, each, { ...values[index]!, source: value.source }, once));
}
