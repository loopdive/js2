// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `object.name`: what an object, its class or a module holds under a name. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { dictOf, enter } from "./dicts.js";
import { raise } from "./errors.js";
import { methodOfBuiltin } from "./methods.js";
import { type Builtin, type ClassObject, NONE, type Super, str, typeName, type Value } from "./values.js";

/** `dict.fromkeys` */
const dictOfKeys = (run: Evaluator): Builtin => ({
  kind: "builtin",
  name: "fromkeys",
  call: ({ values: [keys, value = NONE] }, at) => {
    const dict = dictOf([]);
    for (const key of run.iterate(keys!, at)) enter(dict, key, value, at);
    return dict;
  },
});

/** What `self.name` means for `found` in the class of `self`. */
function bound(run: Evaluator, found: Value, self: Value, type: ClassObject, at: Node): Value {
  if (found.kind === "function") return { kind: "method", self, callee: found };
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
      if (name === "__qualname__") return str(object.qualifiedName);
      const found = object.find(name);
      return found?.kind === "descriptor" && found.role !== "property" ? bound(run, found, object, object, at) : found;
    }
    case "builtin":
    case "function":
      if (object.name === "dict" && name === "fromkeys") return dictOfKeys(run);
      return name === "__name__" ? str(object.name) : undefined;
    case "instance": {
      if (name === "__class__") return object.type;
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

/** All attributes that Python's own types have, besides those with underscores around. */
const OF_FLOAT = "as_integer_ratio conjugate imag is_integer real";
const OF_INT = `${OF_FLOAT} bit_count bit_length denominator from_bytes numerator to_bytes`;
const ATTRIBUTES: Readonly<Record<string, string>> = {
  list: "append clear copy count extend index insert pop remove reverse sort",
  tuple: "count index",
  int: OF_INT,
  bool: OF_INT,
  float: `${OF_FLOAT} fromhex hex`,
};

const isInPython = (object: Value, name: string): boolean => {
  const names = object.kind === "instance" ? undefined : ATTRIBUTES[typeName(object)];
  return !names || names.split(" ").includes(name);
};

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

/** Python's `object` has most names with underscores around; these are only there where a class defines them. */
const isInherited = (name: string): boolean =>
  /^__\w+__$/.test(name) && !/^__(post_init|call|len|iter|contains|getitem|setitem|enter|exit)__$/.test(name);

/** Undefined: the object surely has no such attribute. */
export function attributeIfAny(run: Evaluator, object: Value, name: string, at: Node): Value | undefined {
  const found = findAttribute(run, object, name, at);
  if (!found && ((!isFromProgram(object) && isInPython(object, name)) || isInherited(name)))
    refuse(`'${nameOf(object)}.${name}' is not supported`, at);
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
  const inherited = object.kind === "instance" ? object.type.find(name) : undefined;
  if (inherited?.kind === "descriptor" && inherited.role === "property")
    raise("AttributeError", `property '${name}' of '${typeName(object)}' object has no setter`, at);
  if (object.kind !== "instance" && object.kind !== "class" && object.kind !== "module")
    refuse(`'${typeName(object)}' object has no attribute '${name}' that can change`, at);
  else run.heap.set(object.cells, name, value);
}

/** The names of the classes behind `owner` in the order of `self`'s. */
function ofSuper(run: Evaluator, { self, owner }: Super, name: string, at: Node): Value | undefined {
  const order = self.kind === "instance" ? self.type.order : self.kind === "class" ? self.order : [];
  for (const { cells } of order.slice(order.indexOf(owner) + 1)) {
    const found = cells.get(name);
    if (found) return bound(run, found, self, self.kind === "instance" ? self.type : (self as ClassObject), at);
  }
  return name === "__init__" ? { kind: "builtin", name, call: () => NONE } : undefined;
}

export const isInstanceOf = (value: Value, type: Value): boolean =>
  type.kind === "tuple"
    ? type.items.some((each) => isInstanceOf(value, each))
    : value.kind === "instance"
      ? isSubclass(value.type, type)
      : type.kind === "builtin" &&
        (typeName(value) === type.name ||
          (type.name === "int" && typeName(value) === "bool") ||
          (type.name === "type" && (value.kind === "class" || isType(value))));

/** A class of the library that extends one of Python's own types names that as `_extends`. */
const isSubclass = (type: ClassObject, wanted: Value): boolean =>
  wanted.kind === "class"
    ? type.order.includes(wanted)
    : wanted.kind === "builtin" && type.order.some(({ cells }) => cells.get("_extends") === wanted);

/** One of Python's own types, which are functions here. */
const isType = (value: Value): value is Builtin =>
  value.kind === "builtin" && /^(int|float|bool|str|list|tuple|dict|set|range|slice|type)$/.test(value.name);

export function isSubclassOf(type: Value, wanted: Value, at: Node): boolean {
  if (wanted.kind === "tuple") return wanted.items.some((each) => isSubclassOf(type, each, at));
  if (type.kind === "class") return isSubclass(type, wanted);
  if (!isType(type)) return raise("TypeError", "issubclass() arg 1 must be a class", at);
  return type === wanted || (type.name === "bool" && isType(wanted) && wanted.name === "int");
}
