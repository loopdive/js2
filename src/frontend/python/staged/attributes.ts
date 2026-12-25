// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `object.name`: what an object, its class or a module holds under a name. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { raise } from "./errors.js";
import { dictOf } from "./functions.js";
import { methodOfBuiltin } from "./methods.js";
import { type ClassObject, ListObject, NONE, type Super, str, typeName, type Value } from "./values.js";

/** What `self.name` means for `found` in the class of `self`. */
function bound(run: Evaluator, found: Value, self: Value, type: ClassObject, at: Node): Value {
  if (found.kind === "function" || found.kind === "builtin") return { kind: "method", self, callee: found };
  if (found.kind !== "descriptor") return found;
  if (found.role === "property") return run.call(found.callee, { values: [self], keywords: new Map() }, at);
  return found.role === "staticmethod" ? found.callee : { kind: "method", self: type, callee: found.callee };
}

export function findAttribute(run: Evaluator, object: Value, name: string, at: Node): Value | undefined {
  switch (object.kind) {
    case "module":
      if (object.origin === "absent") refuse(`the module '${object.name}' is not supported`, at);
      return object.cells.get(name) ?? (object.origin === "library" ? run.partOf(object, name, at) : undefined);
    case "class": {
      if (name === "__name__") return str(object.name);
      if (name === "__annotations__") return new ListObject(object.annotated.map(str));
      const found = object.find(name);
      return found?.kind === "descriptor" && found.role !== "property" ? bound(run, found, object, object, at) : found;
    }
    case "function":
      return name === "__name__" ? str(object.name) : undefined;
    case "instance": {
      if (name === "__class__") return object.type;
      if (name === "__dict__") return dictOf(object.cells);
      const own = object.cells.get(name);
      if (own) return own;
      const found = object.type.find(name);
      if (found) return bound(run, found, object, object.type, at);
      const fallback = object.type.find("__getattr__");
      return fallback && run.call(fallback, { values: [object, str(name)], keywords: new Map() }, at);
    }
    case "super":
      return ofSuper(run, object, name, at);
    case "slice":
      return name === "start" || name === "stop" || name === "step" ? object[name] : undefined;
    default:
      return methodOfBuiltin(run, object, name);
  }
}

const nameOf = (object: Value): string => (object.kind === "module" ? object.name : typeName(object));

/** Whether all attributes are known. Python has more for its own types and modules than there are here. */
function isFromProgram(object: Value): boolean {
  switch (object.kind) {
    case "module":
      return object.origin === "program";
    case "instance":
      return !object.type.isFromLibrary;
    case "class":
      return !object.isFromLibrary;
    case "super":
      return !object.owner.isFromLibrary;
    default:
      return object.kind === "none";
  }
}

/** Undefined: the object surely has no such attribute. */
export function attributeIfAny(run: Evaluator, object: Value, name: string, at: Node): Value | undefined {
  const found = findAttribute(run, object, name, at);
  if (!found && !isFromProgram(object)) refuse(`'${nameOf(object)}.${name}' is not supported`, at);
  return found;
}

export const attributeOf = (run: Evaluator, object: Value, name: string, at: Node): Value =>
  attributeIfAny(run, object, name, at) ??
  raise(
    "AttributeError",
    object.kind === "module"
      ? `module '${object.name}' has no attribute '${name}'`
      : `'${typeName(object)}' object has no attribute '${name}'`,
    at,
  );

export function setAttribute(run: Evaluator, object: Value, name: string, value: Value, at: Node): void {
  if (object.kind !== "instance" && object.kind !== "class" && object.kind !== "module")
    refuse(`'${typeName(object)}' object has no attribute '${name}' that can change`, at);
  else run.heap.set(object.cells, name, value);
}

/** The names of the classes behind `owner` in the order of `self`'s. */
function ofSuper(run: Evaluator, { self, owner }: Super, name: string, at: Node): Value | undefined {
  const order = self.kind === "instance" ? self.type.order : self.kind === "class" ? self.order : [];
  for (const { cells } of order.slice(order.indexOf(owner) + 1)) {
    const found = cells.get(name);
    if (found) return bound(run, found, self, owner, at);
  }
  return name === "__init__" ? { kind: "builtin", name, call: () => NONE } : undefined;
}

export const isInstanceOf = (value: Value, type: Value): boolean =>
  type.kind === "tuple"
    ? type.items.some((each) => isInstanceOf(value, each))
    : type.kind === "class"
      ? value.kind === "instance" && value.type.order.includes(type)
      : type.kind === "builtin" &&
        (typeName(value) === type.name || (type.name === "int" && typeName(value) === "bool"));
