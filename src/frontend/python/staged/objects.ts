// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What Python's `object` and `type` do, behind the methods of the program's own classes. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { checkArguments, type Signature, takes } from "./signatures.js";
import { descriptorOf } from "./descriptors.js";
import { classFromNamespace } from "./classes.js";
import {
  type Arguments,
  bool,
  type Cells,
  ClassObject,
  Instance,
  isSet,
  NONE,
  typeName,
  type Value,
} from "./values.js";

/** Each takes the object that it is about first. */
type Methods = Readonly<
  Record<
    string,
    Signature<(run: Evaluator, args: readonly Value[], at: Node, keywords: Arguments["keywords"]) => Value>
  >
>;

const nameIn = (value: Value | undefined, at: Node): string =>
  value?.kind === "str" ? value.value : refuse("only a name known at compile time is supported here", at);

/** Where `object` has the attributes that the program gives it. */
function cellsOf(object: Value, name: string, at: Node): Cells {
  if (name === "__class__" || name === "__dict__") refuse(`a change of ${name} is not supported`, at);
  if (object.kind === "instance" && !object.type.hasDict)
    raise("AttributeError", `'${typeName(object)}' object has no attribute '${name}'`, at);
  if (object.kind === "descriptor" && name === "__isabstractmethod__")
    raise("AttributeError", `attribute '${name}' of '${object.role}' objects is not writable`, at);
  switch (object.kind) {
    case "instance":
    case "class":
    case "module":
    case "function":
      return object.cells;
    case "dict":
      if (object.attributes) return object.attributes;
  }
  return refuse(`'${typeName(object)}' object has no attribute '${name}' that can change`, at);
}

/** Python checks abstractness at allocation, including explicit object.__new__ calls. */
export function newObject(type: ClassObject, at: Node): Instance {
  const missing = type.cells.get("__abstractmethods__");
  if (missing && !isSet(missing)) return refuse("expected a set of abstract methods", at);
  if (missing?.cells.size) {
    const names = missing
      .inOrder()
      .map((key) => nameIn(key, at))
      .sort();
    const methods = names.map((name) => `'${name}'`).join(", ");
    raise(
      "TypeError",
      `Can't instantiate abstract class ${type.name} without an implementation for abstract method${names.length === 1 ? "" : "s"} ${methods}`,
      at,
    );
  }
  return new Instance(type);
}

const OF_OBJECT: Methods = {
  __new__: takes(1, (run, [type], at) =>
    type?.kind === "class" && !type.order.some((base) => base.builtin)
      ? newObject(type, at)
      : refuse("object.__new__() needs a plain class", at),
  ),
  __init__: takes([1, Infinity], () => NONE, "**"),
  __init_subclass__: takes(
    1,
    (_, [cls], at, keywords) => {
      if (cls?.kind !== "class") return refuse("__init_subclass__() needs a class", at);
      if (keywords.size) return raise("TypeError", `${cls.name}.__init_subclass__() takes no keyword arguments`, at);
      return NONE;
    },
    "**",
  ),
  __setattr__: takes(3, (run, [self, attribute, value], at) => {
    const name = nameIn(attribute, at);
    const inherited = self!.kind === "instance" ? descriptorOf(self.type.find(name)) : undefined;
    if (inherited?.role !== "property") run.heap.set(cellsOf(self!, name, at), name, value!);
    else if (inherited.setter && inherited.setter.kind !== "none")
      run.call(inherited.setter, { values: [self!, value!], keywords: new Map() }, at);
    else raise("AttributeError", `property '${name}' of '${typeName(self!)}' object has no setter`, at);
    return NONE;
  }),
  __delattr__: takes(2, (run, [self, attribute], at) => {
    const name = nameIn(attribute, at);
    const inherited = self!.kind === "instance" ? descriptorOf(self.type.find(name)) : undefined;
    if (inherited?.role === "property") {
      if (!inherited.deleter || inherited.deleter.kind === "none")
        return raise("AttributeError", `property '${name}' of '${typeName(self!)}' object has no deleter`, at);
      run.call(inherited.deleter, { values: [self!], keywords: new Map() }, at);
      return NONE;
    }
    const cells = cellsOf(self!, name, at);
    if (!cells.has(name)) raise("AttributeError", `'${typeName(self!)}' object has no attribute '${name}'`, at);
    run.heap.delete(cells, name);
    return NONE;
  }),
};

const OF_TYPE: Methods = {
  __new__: takes(4, (run, args, at, keywords) => classFromNamespace(run, args, at, keywords), "**"),
  __instancecheck__: takes(2, (_, [type, value], at) =>
    type?.kind === "class" ? bool(hasClass(value!, type)) : refuse("type.__instancecheck__() takes a class", at),
  ),
};

/** Whether `type` is the class of `value` or one that this extends. */
export const hasClass = (value: Value, type: ClassObject): boolean =>
  isObject(type) ||
  (value.kind === "instance" && value.type.order.includes(type)) ||
  (value.kind === "class" && !!value.metaclass?.order.includes(type));

/** Python's `object`, which every class extends without saying so. */
export const isObject = (type: Value): boolean => type.kind === "class" && type.name === "object" && !type.definition;

export function classWith(
  run: Evaluator,
  name: string,
  methods: Methods,
  bases: readonly ClassObject[] = [],
): ClassObject {
  const type = new ClassObject(name, bases);
  for (const [name, signature] of Object.entries(methods))
    type.cells.set(name, {
      kind: "builtin",
      name,
      call: (args, at) => {
        checkArguments(name, signature, args, at);
        return signature.call(run, args.values, at, args.keywords);
      },
    });
  return type;
}

export const objectClass = (run: Evaluator): ClassObject => classWith(run, "object", OF_OBJECT);
/** What a metaclass extends. As a function, `type` is one of the builtins. */
export const typeClass = (run: Evaluator): ClassObject => classWith(run, "type", OF_TYPE);
