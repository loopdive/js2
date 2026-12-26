// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What an assignment can write: a variable, an element of a list, a field of an instance. */
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { indexed, storeElement } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { readField, writeField } from "./instances.js";
import { lowerExpression } from "./lower-expression.js";
import type { Expression } from "./syntax.js";
import { isList, type ValueType } from "./types.js";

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
      const object = lowerExpression(body, target.object);
      const index = lowerExpression(body, target.index);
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
          read: () => lowerExpression(body, target),
          write: (value) => {
            const { initialization, self } = own;
            if (!initialization.type.knows(name)) initialization.type.defineField(name, value.type, target);
            writeField(body, self, name, value, target);
            body.bind(initialization.keyOf(name));
          },
        };
      const object = lowerExpression(body, target.object);
      return {
        read: () => readField(body, object, name, target),
        write: (value) => writeField(body, object, name, value, target),
      };
    }
    default:
      return refuse("only a name, an element or a field can be assigned", target);
  }
}

/** The type of what `target` holds, without evaluating it; undefined if that is not known yet. */
export function targetType(body: PythonBody, target: Expression): ValueType | undefined {
  if (target.kind === "name") return body.typeOf(target.name);
  if (target.kind !== "index" && target.kind !== "attribute") return undefined;
  const object = targetType(body, target.object);
  if (!object) return undefined;
  if (target.kind === "index") return isList(object) ? object.element : undefined;
  return isInstance(object) ? object.field(target.name) : undefined;
}

/** Whether `target` is a field of an object of TypeScript. */
export function isForeignField(body: PythonBody, target: Expression): boolean {
  const object = target.kind === "attribute" ? targetType(body, target.object) : undefined;
  return object !== undefined && isInstance(object) && object.isForeign;
}
