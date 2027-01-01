// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What Python's `object` and `type` do, behind the methods of the program's own classes. */
import { refuse } from "../diagnostics.js";
import { methodOfBuiltin } from "./methods.js";
import { allocated } from "./finalizers.js";
import type { Node } from "../syntax.js";
import { changeSpecial } from "./function-attributes.js";
import { classAttribute, instanceAttribute } from "./attributes.js";
import { reprOf } from "./text.js";
import { reduceObject } from "./reduce.js";
import { raiseInstance } from "./exceptions.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { checkArguments, type Signature, takes } from "./signatures.js";
import { annotationsOf } from "./deferred.js";
import { writeSlot } from "./slots.js";
import { Slot } from "./values.js";
import { changeDescriptor, descriptorOf } from "./descriptors.js";
import { classFromNamespace } from "./classes.js";
import { replaceBases } from "./class-bases.js";
import {
  type Arguments,
  bool,
  Cells,
  ClassObject,
  DictObject,
  Instance,
  int,
  isSet,
  isType,
  ListObject,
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
  if (object.kind === "instance" && name === "__weakref__" && object.type.hasWeakRef)
    return raise("AttributeError", `attribute '__weakref__' of '${typeName(object)}' objects is not writable`, at);
  if (object.kind === "instance" && !object.type.hasDict)
    raise("AttributeError", `'${typeName(object)}' object has no attribute '${name}'`, at);
  if (object.kind === "range")
    return raise(
      "AttributeError",
      ["start", "stop", "step"].includes(name) ? "readonly attribute" : `'range' object has no attribute '${name}'`,
      at,
    );
  if (object.kind === "descriptor" && name === "__doc__" && object.metadata) return object.metadata;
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
export function newObject(run: Evaluator, type: ClassObject, at: Node): Instance {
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
  return allocated(run, new Instance(type));
}

function descriptorOn(self: Value, name: string): Value | undefined {
  if (self.kind === "instance") return self.type.find(name);
  if (self.kind === "class") return self.metaclass?.find(name);
  return undefined;
}

const unordered: Methods[string] = takes(2, (run) => run.builtins.get("NotImplemented")!);
const OF_OBJECT: Methods = {
  __getattribute__: takes(2, (run, [self, attr], at) => {
    const name = nameIn(attr, at);
    if (self?.kind === "class")
      return (
        classAttribute(run, self, name, at) ??
        raise("AttributeError", "type object '" + self.name + "' has no attribute '" + name + "'", at)
      );
    if (self?.kind !== "instance") return refuse("object.__getattribute__ requires an instance here", at);
    return (
      instanceAttribute(run, self, name, at) ??
      raise("AttributeError", `'${typeName(self)}' object has no attribute '${name}'`, at)
    );
  }),
  __lt__: unordered,
  __le__: unordered,
  __gt__: unordered,
  __ge__: unordered,
  __str__: takes(1, (run, [self], at) => reprOf(run, self!, at)),
  __reduce_ex__: takes(2, reduceObject),
  __new__: takes(1, (run, [type], at) =>
    type?.kind === "class" && !type.order.some((base) => base.builtin)
      ? newObject(run, type, at)
      : refuse("object.__new__() needs a plain class", at),
  ),
  __init__: takes(
    [1, Infinity],
    (run, [self, ...args], at, keywords) => {
      if ((!args.length && !keywords.size) || self?.kind !== "instance") return NONE;
      const init = self.type.find("__init__"),
        make = self.type.find("__new__");
      const inherited = !init || init === run.object.find("__init__");
      if (inherited && make && make !== run.object.find("__new__")) return NONE;
      return raise(
        "TypeError",
        (inherited ? self.type.name : "object") + ".__init__() takes exactly one argument (the instance to initialize)",
        at,
      );
    },
    "**",
  ),
  __init_subclass__: takes(
    1,
    (run, [cls], at, keywords) => {
      if (cls?.kind !== "class") return refuse("__init_subclass__() needs a class", at);
      if (keywords.size)
        return raiseInstance(run, "TypeError", `${cls.name}.__init_subclass__() takes no keyword arguments`, at);
      return NONE;
    },
    "**",
  ),
  __setattr__: takes(3, (run, [self, attribute, value], at) => {
    const name = nameIn(attribute, at);
    if (self?.kind === "class" && name === "__bases__") return replaceBases(run, self, value!, at);
    if (changeSpecial(run, self!, name, value, at)) return NONE;
    const found = descriptorOn(self!, name);
    if (found instanceof Slot) return writeSlot(run, found, self!, value, at);
    if (changeDescriptor(run, found, self!, value, at)) return NONE;
    const inherited = descriptorOf(found);
    if (inherited?.role !== "property") {
      const cells = cellsOf(self!, name, at);
      if (self?.kind === "instance" && cells === self.cells && !cells.has(name))
        self.dict.keys.set(name, run.identities.intern(attribute!, at));
      run.heap.set(cells, name, value!);
    } else if (inherited.setter && inherited.setter.kind !== "none")
      run.call(inherited.setter, { values: [self!, value!], keywords: new Map() }, at);
    else raise("AttributeError", `property '${name}' of '${typeName(self!)}' object has no setter`, at);
    return NONE;
  }),
  __delattr__: takes(2, (run, [self, attribute], at) => {
    const name = nameIn(attribute, at);
    if (changeSpecial(run, self!, name, undefined, at)) return NONE;
    const found = descriptorOn(self!, name);
    if (found instanceof Slot) return writeSlot(run, found, self!, undefined, at);
    if (changeDescriptor(run, found, self!, undefined, at)) return NONE;
    const inherited = descriptorOf(found);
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

/** A Python MRO exposes builtin type objects, not their internal base records. */
export function resolutionOrder(run: Evaluator, cls: Value, at: Node): Value[] {
  if (cls.kind === "builtin" && isType(cls)) {
    const base =
      cls.name === "bool" ? "int" : cls.name === "defaultdict" || cls.name === "OrderedDict" ? "dict" : undefined;
    return base ? [cls, run.builtins.get(base)!, run.object] : [cls, run.object];
  }
  if (cls.kind !== "class") return raise("TypeError", "mro() requires a type", at);
  const order = cls.order.map((base) => base.builtin ?? base);
  if (!order.includes(run.object)) order.push(run.object);
  return order;
}

const OF_TYPE: Methods = {
  __getattribute__: OF_OBJECT.__getattribute__!,
  mro: takes(1, (run, [cls], at) => new ListObject(resolutionOrder(run, cls!, at))),
  __call__: takes(
    [0, Infinity],
    (run, [cls, ...values], at, keywords) => {
      if (!cls) return raise("TypeError", "descriptor '__call__' of 'type' object needs an argument", at);
      if (cls.kind === "class") return run.construct(cls, { values, keywords }, at);
      if (cls.kind === "builtin" && isType(cls)) return run.call(cls, { values, keywords }, at);
      return raise("TypeError", `descriptor '__call__' requires a 'type' object but received a '${typeName(cls)}'`, at);
    },
    "**",
  ),
  __setattr__: OF_OBJECT.__setattr__!,
  __delattr__: OF_OBJECT.__delattr__!,
  __prepare__: takes([0, Infinity], () => new DictObject(), "**"),
  __new__: takes(
    [1, Infinity],
    (run, args, at, keywords) => {
      if (args.length !== 4)
        return raiseInstance(
          run,
          "TypeError",
          `type.__new__() takes exactly 3 arguments (${args.length - 1} given)`,
          at,
        );
      return classFromNamespace(run, args, at, keywords);
    },
    "**",
  ),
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
      self: name === "__new__" ? type : undefined,
      call: (args, at) => {
        checkArguments(name, signature, args, at);
        return signature.call(run, args.values, at, args.keywords);
      },
    });
  return type;
}

export function booleanClass(run: Evaluator, integer: ClassObject): ClassObject {
  const base = classWith(
    run,
    "bool",
    {
      __new__: takes(
        [0, Infinity],
        (run, [type, ...values], at, keywords) => {
          if (!type) return raise("TypeError", "bool.__new__(): not enough arguments", at);
          if (type !== base.builtin) {
            if (!isType(type) || (type.kind !== "class" && type.kind !== "builtin"))
              return raise("TypeError", "bool.__new__(X): X is not a type object (" + typeName(type) + ")", at);
            return raise("TypeError", `bool.__new__(${type.name}): ${type.name} is not a subtype of bool`, at);
          }
          return run.call(type, { values, keywords }, at);
        },
        "**",
      ),
    },
    [integer],
  );
  base.builtin = run.builtins.get("bool");
  return base;
}

/** int.bit_length(x) and x.bit_length() must use the same wide and dynamic implementations. */
function integerMethod(name: string): Methods[string] {
  return takes(1, (run, [self], at, keywords) => {
    const value = self?.kind === "instance" ? self.scalarValue : self;
    if (value?.kind === "split integer") return refuse(name + " needs a materialized integer", at);
    const target = value?.kind === "bool" ? int(Number(value.value)) : value;
    if (!target || typeName(target) !== "int")
      return raise(
        "TypeError",
        "descriptor '" + name + "' for 'int' objects doesn't apply to a '" + typeName(self!) + "' object",
        at,
      );
    return run.call(methodOfBuiltin(run, target, name)!, { values: [], keywords }, at);
  });
}

const INTEGER_METHODS: Methods = {
  __index__: integerMethod("__index__"),
  bit_length: integerMethod("bit_length"),
  bit_count: integerMethod("bit_count"),
  is_integer: integerMethod("is_integer"),
};

export function scalarClass(run: Evaluator, name: "int" | "float" | "str" | "bytes"): ClassObject {
  const base = classWith(
    run,
    name,
    {
      ...(name === "int" ? INTEGER_METHODS : {}),
      __new__: takes(
        [1, name === "float" ? 2 : name === "int" ? 3 : 4],
        (run, [type, ...values], at, keywords) => {
          if (name === "int" && type === run.builtins.get("bool"))
            return raise("TypeError", "int.__new__(bool) is not safe, use bool.__new__()", at);
          const result = run.call(base.builtin!, { values, keywords }, at);
          if (type === base.builtin) return result;
          if (type?.kind !== "class" || !type.order.includes(base))
            return raise("TypeError", name + ".__new__() needs a " + name + " subclass", at);
          if (result.kind !== name) return refuse(name + " subclasses need a known value", at);
          return new Instance(type, undefined, undefined, result);
        },
        "**",
      ),
    },
    [run.object],
  );
  base.builtin = run.builtins.get(name);
  return base;
}

function annotationsDescriptor(run: Evaluator): Instance {
  const descriptor: Instance = new Instance(
    classWith(run, "getset_descriptor", {
      __get__: takes([1, 2], (run, [owner], at) =>
        owner?.kind === "none" ? descriptor : classAnnotations(run, owner!, at),
      ),
    }),
  );
  descriptor.cells.set("__name__", { kind: "str", value: "__annotations__" });
  return descriptor;
}

/** ABC hooks test membership in each MRO entry's own namespace. Builtin
 * type records are partial, so only report absence for known protocols. */
export function typeNamespace(run: Evaluator, owner: Value = run.type.builtin!): Instance {
  const base = owner === run.type.builtin ? run.type : run.builtinBases.get(owner);
  const own = (name: string, at: Node) => {
    if (base === run.type && name === "__annotations__") return annotationsDescriptor(run);
    const value = base?.cells.get(name);
    if (value) return value;
    // None of the intrinsic Python types implements the filesystem protocol.
    if (name === "__fspath__") return undefined;
    return refuse(`${base?.name ?? typeName(owner)}.__dict__['${name}'] is not supported`, at);
  };
  return new Instance(
    classWith(run, "mappingproxy", {
      __contains__: takes(2, (_, [, key], at) => bool(own(nameIn(key, at), at) !== undefined)),
      __getitem__: takes(2, (_, [, key], at) => {
        const name = nameIn(key, at);
        return own(name, at) ?? raise("KeyError", "'" + name + "'", at);
      }),
    }),
  );
}

export function classAnnotations(run: Evaluator, owner: Value, at: Node): Value {
  if (owner.kind === "builtin" || owner === run.object) return raise("AttributeError", "__annotations__", at);
  if (owner.kind !== "class") return raise("TypeError", "expected a type", at);
  return annotationsOf(run, owner, at);
}

export const objectClass = (run: Evaluator): ClassObject => classWith(run, "object", OF_OBJECT);
/** What a metaclass extends. As a function, `type` is one of the builtins. */
export const typeClass = (run: Evaluator): ClassObject => classWith(run, "type", OF_TYPE);
