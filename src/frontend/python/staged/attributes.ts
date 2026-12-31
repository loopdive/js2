// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `object.name`: what an object, its class or a module holds under a name. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { dictOf, enter } from "./dicts.js";
import { raise } from "./errors.js";
import { viewAttribute } from "./buffers.js";
import { methodOfBuiltin } from "./methods.js";
import { hasClass } from "./objects.js";
import { descriptorAttribute, descriptorOf } from "./descriptors.js";
import { isKnownTrue } from "./operators.js";
import {
  type Builtin,
  type ClassObject,
  type FunctionObject,
  isType,
  ListObject,
  type ModuleObject,
  NONE,
  type Super,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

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
  const wrapped = descriptorOf(found);
  if (!wrapped) return found;
  const { role, callee } = wrapped;
  if (role === "property") {
    if (callee.kind === "none") return raise("AttributeError", "property has no getter", at);
    return run.call(callee, { values: [self], keywords: new Map() }, at);
  }
  return role === "staticmethod" ? callee : { kind: "method", self: type, callee };
}

export function findAttribute(run: Evaluator, object: Value, name: string, at: Node): Value | undefined {
  if (name === "__class__" && object.kind !== "instance") {
    if (object.kind === "class") return object.metaclass ?? run.builtins.get("type");
    if (object.kind === "builtin" && isType(object)) return run.builtins.get("type");
    const type = run.builtins.get(typeName(object));
    if (type && isType(type)) return type;
  }
  switch (object.kind) {
    case "module":
      if (object.origin === "absent") refuse(`the module '${object.name}' is not supported`, at);
      return object.cells.get(name) ?? (object.origin === "library" ? ofLibrary(run, object, name, at) : undefined);
    case "class": {
      if (name === "__name__") return str(object.name);
      if (name === "__qualname__") return str(object.qualifiedName);
      if (name === "__mro__") {
        const order = object.order.map((base) => base.builtin ?? base);
        if (!order.includes(run.object)) order.push(run.object);
        return tuple(order);
      }
      if (name === "__dict__") return dictOf(object.cells);
      if (name === "__bases__")
        return tuple(
          object.bases.length
            ? object.bases.map((base) => base.builtin ?? base)
            : object === run.object
              ? []
              : [run.object],
        );
      if (name === "__abstractmethods__") return object.cells.get(name);
      const found = object.find(name);
      const { metaclass } = object;
      const ofMetaclass = found ? undefined : metaclass?.find(name);
      if (ofMetaclass) return bound(run, ofMetaclass, object, metaclass!, at);
      if (!found && name === "__subclasshook__")
        return { kind: "builtin", name, call: () => run.builtins.get("NotImplemented")! };
      if (!found && name === "__subclasses__" && object.definition)
        return { kind: "builtin", name, call: () => new ListObject([...object.subclasses.values()]) };
      const wrapped = descriptorOf(found);
      return found && wrapped && wrapped.role !== "property" ? bound(run, found, object, object, at) : found;
    }
    case "builtin":
      if (name === "__self__") return object.self;
      if (name === "__mro__" && isType(object))
        return tuple(object.name === "bool" ? [object, run.builtins.get("int")!, run.object] : [object, run.object]);
      if (name !== "__name__" && run.builtinBases.has(object)) return run.builtinBases.get(object)!.find(name);
      if (object.name === "dict" && name === "fromkeys") return dictOfKeys(run);
      return name === "__name__" ? str(object.name) : undefined;
    case "function":
      return object.cells.get(name) ?? ofFunction(object, name);
    case "method":
      if (name === "__func__") return object.callee;
      if (name === "__self__") return object.self;
      return findAttribute(run, object.callee, name, at);
    case "descriptor":
      return descriptorAttribute(run, object, name, at);
    case "dict":
      return object.attributes?.get(name) ?? methodOfBuiltin(run, object, name);
    case "instance": {
      if (name === "__class__") return object.type;
      if (name === "__dict__") return object.type.hasDict ? object.dict : undefined;
      const found = object.type.find(name);
      if (found && descriptorOf(found)?.role === "property") return bound(run, found, object, object.type, at);
      const own = object.cells.get(name);
      if (own) return own;
      if (object.descriptorSlots && !found) return descriptorAttribute(run, object, name, at);
      if (object.tupleValue && found?.kind === "builtin" && name !== "__new__" && found === run.tupleBase.find(name))
        return { kind: "method", self: object, callee: found };
      if (found) return bound(run, found, object, object.type, at);
      const fallback = object.type.find("__getattr__");
      return fallback && run.call(fallback, { values: [object, str(name)], keywords: new Map() }, at);
    }
    case "memoryview":
      return viewAttribute(object, name, at) ?? methodOfBuiltin(run, object, name);
    case "super":
      return ofSuper(run, object, name, at);
    case "slice":
      return name === "start" || name === "stop" || name === "step" ? object[name] : undefined;
    default:
      return methodOfBuiltin(run, object, name);
  }
}

/** Another module of the library, or what `__getattr__` in this one gives. */
function ofLibrary(run: Evaluator, module: ModuleObject, name: string, at: Node): Value | undefined {
  const part = run.partOf(module, name, at);
  const fallback = part ? undefined : module.cells.get("__getattr__");
  return part ?? (fallback && run.call(fallback, { values: [str(name)], keywords: new Map() }, at));
}

function ofFunction({ name: own, qualifiedName, scope }: FunctionObject, name: string): Value | undefined {
  if (name === "__name__") return str(own);
  if (name === "__doc__" && scope.module.isLibrary) return NONE;
  return name === "__qualname__" ? str(qualifiedName) : undefined;
}

const nameOf = (object: Value): string => (object.kind === "module" ? object.name : typeName(object));

/** All attributes that Python's own types have, besides those with underscores around. */
const OF_FLOAT = "as_integer_ratio conjugate imag is_integer real";
const OF_INT = `${OF_FLOAT} bit_count bit_length denominator from_bytes numerator to_bytes`;
const ATTRIBUTES: Readonly<Record<string, string>> = {
  list: "append clear copy count extend index insert pop remove reverse sort",
  tuple: "count index",
  frozenset: "copy difference intersection isdisjoint issubset issuperset symmetric_difference union __iter__ __len__",
  int: OF_INT,
  bool: OF_INT,
  float: `${OF_FLOAT} fromhex hex`,
};

const isInPython = (object: Value, name: string): boolean => {
  const names = object.kind === "instance" ? undefined : ATTRIBUTES[typeName(object)];
  return !names || names.split(" ").includes(name);
};

/** Whether it is known that there is no `name`. Python has more for its own types and modules than there are here. */
function surelyLacks(object: Value, name: string): boolean {
  switch (object.kind) {
    case "module":
      return object.origin === "program";
    case "instance":
      return !object.type.isFromLibrary;
    case "class":
      return (
        !object.isFromLibrary &&
        !object.order.some((base) => base.builtin && (base.name === "int" || base.name === "str"))
      );
    case "super":
      return !object.owner.isFromLibrary;
    default:
      // None of Python's own types has a name with one underscore.
      return (
        object.kind === "none" ||
        object.kind === "function" ||
        (object.kind === "builtin" && name === "__fspath__") ||
        /^_(?!_)/.test(name)
      );
  }
}

/** Python's `object` has most names with underscores around; these are only there where a class defines them. */
const isInherited = (name: string): boolean =>
  /^__\w+__$/.test(name) &&
  !/^__(post_init|call|len|iter|next|fspath|contains|getitem|setitem|enter|exit)__$/.test(name);

/** Only the library itself can hold what it has not. */
export function requirePresent(run: Evaluator, found: Value, at: Node): void {
  if (found.kind === "builtin" && found.isAbsent && !run.isInLibrary) refuse(`'${found.name}' is not supported`, at);
}

/** Undefined: the object surely has no such attribute. */
export function attributeIfAny(run: Evaluator, object: Value, name: string, at: Node): Value | undefined {
  const found = findAttribute(run, object, name, at);
  if (found) requirePresent(run, found, at);
  if (name === "__isabstractmethod__" || name === "__abstractmethods__") return found;
  if (object.kind === "instance" && name === "__dict__" && !object.type.hasDict) return undefined;
  if (!found && ((!surelyLacks(object, name) && isInPython(object, name)) || isInherited(name)))
    refuse(`'${nameOf(object)}.${name}' is not supported`, at);
  return found;
}

export const attributeOf = (run: Evaluator, object: Value, name: string, at: Node): Value =>
  attributeIfAny(run, object, name, at) ??
  raise(
    "AttributeError",
    object.kind === "module"
      ? `module '${object.name}' has no attribute '${name}'`
      : `${object.kind === "class" ? `type object '${object.name}'` : `'${typeName(object)}' object`} has no attribute '${name}'`,
    at,
  );

export function setAttribute(run: Evaluator, object: Value, name: string, value: Value, at: Node): void {
  changeWith(run, "__setattr__", object, [str(name), value], at);
}

export function deleteAttribute(run: Evaluator, object: Value, name: string, at: Node): void {
  changeWith(run, "__delattr__", object, [str(name)], at);
}

/** Call the method of the object's class, or else that of `object`. */
function changeWith(run: Evaluator, method: string, object: Value, args: readonly Value[], at: Node): void {
  if (!run.special(object, method, args, at))
    run.call(run.object.cells.get(method)!, { values: [object, ...args], keywords: new Map() }, at);
}

/** The names of the classes behind `owner` in the order of `self`'s. */
function ofSuper(run: Evaluator, { self, owner }: Super, name: string, at: Node): Value | undefined {
  // `self` is a class in a class method, in `__new__` and in the methods of a metaclass.
  const type = self.kind === "instance" ? self.type : (self as ClassObject);
  const { order } = type.order.includes(owner) ? type : type.metaclass!;
  for (const { cells } of [...order.slice(order.indexOf(owner) + 1), run.object]) {
    const found = cells.get(name);
    if (found && name === "__new__") return found;
    if (found?.kind === "builtin") return { kind: "method", self, callee: found };
    if (found) return bound(run, found, self, type, at);
  }
  return undefined;
}

export const isInstanceOf = (run: Evaluator, value: Value, type: Value, at: Node): boolean =>
  type.kind === "tuple" || (type.kind === "annotation" && type.union)
    ? (type.kind === "tuple" ? type.items : type.union!).some((each) => isInstanceOf(run, value, each, at))
    : type.kind === "class"
      ? isKnownInstance(run, value, type, at)
      : type.kind === "builtin" &&
        ((value.kind !== "instance" && typeName(value) === type.name) ||
          (type.name === "dict" && value.kind === "dict") ||
          (type.name === "int" && value.kind !== "instance" && typeName(value) === "bool") ||
          (type.name === "type" && (value.kind === "class" || (value.kind === "builtin" && isType(value)))) ||
          (value.kind === "instance" && isSubclass(value.type, type)));

/** A class of the library that extends one of Python's own types names that as `_extends`. */
export const isSubclass = (type: ClassObject, wanted: Value): boolean =>
  wanted.kind === "class"
    ? type.order.includes(wanted)
    : wanted.kind === "builtin" &&
      type.order.some(({ builtin, cells }) => builtin === wanted || cells.get("_extends") === wanted);

export function isSubclassOf(run: Evaluator, type: Value, wanted: Value, at: Node): boolean {
  if (wanted.kind === "tuple") return wanted.items.some((each) => isSubclassOf(run, type, each, at));
  const check = wanted.kind === "class" && wanted.metaclass?.find("__subclasscheck__");
  if (check) return isKnownTrue(run, run.call(check, { values: [wanted, type], keywords: new Map() }, at), at);
  if (!isType(wanted))
    return raise("TypeError", "issubclass() arg 2 must be a class, a tuple of classes, or a union", at);
  if (wanted === run.object && isType(type)) return true;
  if (type.kind === "class") return isSubclass(type, wanted);
  if (type.kind !== "builtin" || !isType(type)) return raise("TypeError", "issubclass() arg 1 must be a class", at);
  return type === wanted || (type.name === "bool" && wanted.kind === "builtin" && wanted.name === "int");
}

/** The metaclass can have an answer of its own. */
function isKnownInstance(run: Evaluator, value: Value, type: ClassObject, at: Node): boolean {
  const check = type.metaclass?.find("__instancecheck__");
  if (!check) return hasClass(value, type);
  const answer = run.call(check, { values: [type, value], keywords: new Map() }, at);
  return answer.kind === "bool" ? answer.value : refuse("this __instancecheck__ is not supported", at);
}
