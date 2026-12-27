// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What an assignment can write: a variable, an element of a list, a field of an instance. */
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { isDict } from "./dictionaries.js";
import { indexed, indexType, storeElement, unpacked } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { readField, writeField } from "./instances.js";
import type { Expression, ExpressionOf } from "./syntax.js";
import { isList, type ValueType } from "./types.js";
import { adapted, isAny } from "./unions.js";

/** A target whose parts are evaluated. */
interface Target {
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
            if (!initialization.type.knows(name)) initialization.type.defineField(name, value.type, target);
            storeField(body, self, name, value, target);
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

function storeField(body: PythonBody, object: PythonValue, name: string, value: PythonValue, at: Expression): void {
  const type = isInstance(object.type) ? object.type.field(name) : undefined;
  writeField(body, object, name, type ? adapted(body, value, type) : value, at);
}

/** The type of what `target` holds, without evaluating it; undefined if that is not known yet. */
export function targetType(body: PythonBody, target: Expression): ValueType | undefined {
  if (target.kind === "name") return body.typeOf(target.name);
  if (target.kind !== "index" && target.kind !== "attribute") return undefined;
  const { object: of } = target;
  const object = of.kind === "name" ? body.knownType(of.name) : targetType(body, of);
  if (!object) return undefined;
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
    targetOf(body, target, once).write(value);
    return;
  }
  const { elements } = target;
  const values = unpacked(body, value, elements.length, target);
  elements.forEach((each, index) => store(body, each, values[index]!, once));
}
