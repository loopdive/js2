// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `object.name`: what an object, its class or a module holds under a name. */
import { builtinMetadata } from "./builtin-metadata.js";
import { classAnnotations, resolutionOrder, typeNamespace } from "./objects.js";
import { annotationAttribute } from "./type-parameters.js";
import { aliasAttribute, aliasType } from "./generics.js";
import { localNames } from "../names.js";
import { codePositions } from "./code-positions.js";
import { suspensionFlags } from "./closures.js";
import { machineOf, suspensionAttribute, suspensionType } from "./suspension.js";
import { isPythonBuiltin } from "./python-names.js";
import { moduleAttribute, moduleLabel, moduleTypeAttribute, moduleMetadata } from "./module-attributes.js";
import { ofFunction, suspensionNames } from "./function-attributes.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { dictOf, enter, lookupName, storeKey } from "./dicts.js";
import { raiseInstance } from "./exceptions.js";
import { Ended, raise, Raised } from "./errors.js";
import { viewAttribute } from "./buffers.js";
import { byteFactory } from "./byte-codecs.js";
import { sequenceWrapper } from "./repetition.js";
import { cInteger } from "./indices.js";
import { ratioMethod } from "./math-integers.js";
import { integerBytes } from "./integer-bytes.js";
import { complexAttribute } from "./complex.js";
import { iteratorAttribute } from "./iterator-state.js";
import { iteratorOf } from "./iteration.js";
import { itemOf, missingItem } from "./items.js";
import { unboundMethod, unboundText, methodOfBuiltin } from "./methods.js";
import { builtinRepr } from "./text.js";
import { annotationMetadata, annotationProvider } from "./deferred.js";
import { hashMethod } from "./number-hash.js";
import { readSlot } from "./slots.js";
import { Slot } from "./values.js";
import { hasClass } from "./objects.js";
import { descriptorAttribute, descriptorOf, isDataDescriptor } from "./descriptors.js";
import { isKnownTrue, objectComparison } from "./operators.js";
import {
  type Builtin,
  type ClassObject,
  int,
  float,
  isComplex,
  isType,
  isSet,
  ListObject,
  sliceParts,
  NONE,
  type Range,
  type Super,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

/** A non-subclassable builtin and its instances share one allocator. */
function allocator(type: "NoneType" | "function"): Builtin {
  return {
    kind: "builtin",
    name: "__new__",
    call: ({ values: [cls, ...values], keywords }, at) => {
      if (!cls) return raise("TypeError", `${type}.__new__(): not enough arguments`, at);
      if ((cls.kind !== "class" && cls.kind !== "builtin") || !isType(cls))
        return raise("TypeError", `${type}.__new__(X): X is not a type object (${typeName(cls)})`, at);
      if (cls.kind !== "builtin" || cls.name !== type)
        return raise("TypeError", `${type}.__new__(${cls.name}): ${cls.name} is not a subtype of ${type}`, at);
      if (type === "function") return cls.call({ values, keywords }, at);
      if (values.length || keywords.size) return raise("TypeError", "NoneType takes no arguments", at);
      return NONE;
    },
  };
}

const noneNew = allocator("NoneType");
const functionNew = allocator("function");

/** Both Wasm float formats are IEEE 754 with little-endian memory layout. */
const floatFormat: Builtin = {
  kind: "builtin",
  name: "__getformat__",
  call: ({ values, keywords }, at) => {
    if (keywords.size) return raise("TypeError", "float.__getformat__() takes no keyword arguments", at);
    const arg = values[0];
    if (values.length !== 1 || !arg)
      return raise("TypeError", `float.__getformat__() takes exactly one argument (${values.length} given)`, at);
    if (arg.kind !== "str") return raise("TypeError", `__getformat__() argument must be str, not ${typeName(arg)}`, at);
    if (arg.value !== "float" && arg.value !== "double")
      return raise("ValueError", "__getformat__() argument 1 must be 'double' or 'float'", at);
    return str("IEEE, little-endian");
  },
};

/** `dict.fromkeys` */
const dictOfKeys = (run: Evaluator): Builtin => ({
  kind: "builtin",
  name: "fromkeys",
  call: ({ values: [keys, value = NONE] }, at) => {
    const dict = dictOf([]);
    if (keys && (isSet(keys) || keys.kind === "dict")) {
      for (const name of keys.cells.keys()) {
        const key = keys.keyOf(name);
        storeKey(dict, lookupName(run, dict, key, at, name), key, value);
      }
    } else for (const key of run.iterate(keys!, at)) enter(dict, key, value, at, run);
    return dict;
  },
});

/** What `self.name` means for `found` in the class of `self`. */
function bound(run: Evaluator, found: Value, self: Value, type: Value, at: Node): Value {
  if (found instanceof Slot && self.kind !== "class")
    return readSlot(found, self, at) ?? raise("AttributeError", found.member, at);
  if (found.kind === "function") return self === NONE ? found : { kind: "method", self, callee: found };
  const wrapped = descriptorOf(found);
  if (found.kind === "builtin" && self.kind === "instance" && self.container && found.name !== "__new__") {
    const base = run.builtinBases.get(run.builtins.get(self.container.kind)!);
    if (base?.find(found.name) === found) return { kind: "method", self, callee: found };
  }
  if (!wrapped) return run.special(found, "__get__", [self, type], at) ?? found;
  const { role, callee } = wrapped;
  if (role === "property") {
    if (self === NONE) return found;
    if (callee.kind === "none") return raise("AttributeError", "property has no getter", at);
    return run.call(callee, { values: [self], keywords: new Map() }, at);
  }
  return role === "staticmethod" ? callee : { kind: "method", self: type, callee };
}

const objectWrappers = new Set(["__str__", "__init__", "__lt__", "__le__", "__gt__", "__ge__"]);

/** Implicit class operations look on the metaclass even when the class shadows the name. */
export function metaclassMethod(run: Evaluator, cls: ClassObject, name: string, at: Node): Value | undefined {
  const meta = cls.metaclass ?? run.type;
  const found = meta.find(name);
  if (found?.kind === "builtin" && found === run.type.cells.get(name) && name !== "__new__")
    return { kind: "method", self: cls, callee: found };
  return found && bound(run, found, cls, meta, at);
}

export function classAttribute(run: Evaluator, object: ClassObject, name: string, at: Node): Value | undefined {
  const descriptor = object.metaclass?.find(name);
  if (
    descriptor &&
    (descriptorOf(descriptor)?.role === "property" || (isDataDescriptor(descriptor) && descriptor.type.find("__get__")))
  )
    return bound(run, descriptor, object, object.metaclass!, at);
  if (name === "__type_params__") return object.cells.get(name) ?? tuple([]);
  if (name === "__module__" && !object.definition && !object.isFromLibrary) return str("builtins");
  if (name === "__module__" && object.isFromLibrary)
    return object.cells.get(name) ?? object.annotationScope?.module.cells.get("__name__");
  if (name === "__name__") return str(object.name);
  if (name === "__doc__") return object.cells.get(name) ?? NONE;
  if (name === "__qualname__") return object.cells.get(name) ?? str(object.qualifiedName);
  if (name === "__mro__") return tuple(resolutionOrder(run, object, at));
  if (name === "__dict__") return dictOf(object.cells);
  if (name === "__annotate__" && object !== run.object) return annotationProvider(run, object);
  if (name === "__annotations__" && object !== run.object) return classAnnotations(run, object, at);
  if (name === "__bases__" || name === "__base__") {
    const bases = object.bases.length
      ? object.bases.map((base) => base.builtin ?? base)
      : object === run.object
        ? []
        : [run.object];
    return name === "__bases__" ? tuple(bases) : (bases[0] ?? NONE);
  }
  if (name === "__abstractmethods__") return object.cells.get(name);
  const found =
    object.find(name) ??
    (name === "__eq__" || name === "__ne__" ? objectComparison(run, name) : undefined) ??
    (name === "__new__" || objectWrappers.has(name) ? run.object.find(name) : undefined);
  if (!found && object.order.some((cls) => cls.builtin === run.builtins.get("complex"))) {
    const method = complexAttribute(run, object, name);
    if (method) return method;
  }
  if (name === "__hash__" && !found)
    return hashMethod(run, object.order.find((base) => base.builtin)?.name ?? "object");
  const ofMetaclass = found ? undefined : metaclassMethod(run, object, name, at);
  if (ofMetaclass) return ofMetaclass;
  if (!found && name === "__subclasshook__")
    return { kind: "builtin", name, call: () => run.builtins.get("NotImplemented")! };
  if (!found && name === "__subclasses__" && (object.definition || object === run.object))
    return {
      kind: "builtin",
      name,
      call: ({ values, keywords }, site) => {
        if (values.length || keywords.size) return raise("TypeError", "__subclasses__() takes no arguments", site);
        const result = new Set<Value>();
        if (object === run.object)
          for (const cls of run.builtins.values()) {
            if (cls.kind === "builtin" && isType(cls) && resolutionOrder(run, cls, site)[1] === object) result.add(cls);
          }
        for (const child of object.subclasses.values()) result.add(child);
        return new ListObject([...result]);
      },
    };
  const wrapped = descriptorOf(found);
  if (found && wrapped) return bound(run, found, NONE, object, at);
  if (found?.kind === "instance" && !(found instanceof Slot) && !wrapped)
    return run.special(found, "__get__", [NONE, object], at) ?? found;
  return found;
}

export function findAttribute(run: Evaluator, object: Value, name: string, at: Node): Value | undefined {
  if (name === "__get__" && (object.kind === "function" || descriptorOf(object))) {
    return {
      kind: "builtin",
      name,
      self: object,
      call: ({ values, keywords }, node) => {
        const [self, owner] = values;
        if (!self || keywords.size || values.length > 2)
          return raise("TypeError", "__get__ expects one or two positional arguments", node);
        const type = owner && owner !== NONE ? owner : self === NONE ? undefined : pythonType(run, self);
        if (!type) return raise("TypeError", "__get__(None, None) is invalid", node);
        return bound(run, object, self, type, node);
      },
    };
  }
  if (object.kind === "iterator" || object.kind === "instance") {
    const machine = machineOf(object);
    const special = machine
      ? suspensionAttribute(machine, object, name)
      : object.kind === "iterator"
        ? iteratorAttribute(run, object, name)
        : undefined;
    if (special) return special;
  }
  if (isComplex(object) || (object.kind === "builtin" && object.name === "complex")) {
    const result = complexAttribute(run, object, name);
    if (result) return result;
  }
  if (
    name === "__mul__" ||
    name === "__rmul__" ||
    name === "__imul__" ||
    name === "__setitem__" ||
    name === "__delitem__"
  ) {
    const slot = sequenceWrapper(run, object, name);
    if (slot) return slot;
  }
  if (object.kind === "slice" || name === "__getitem__") {
    const slot = sequenceSlot(run, object, name);
    if (slot) return slot;
  }
  if (name === "__doc__" || name === "__text_signature__") {
    const owner = metadataOwner(run, object, name);
    const metadata = builtinMetadata(run, owner, name);
    if (metadata) return metadata;
  }
  if (name === "__getformat__" && (object.kind === "float" || object === run.builtins.get("float"))) return floatFormat;
  if (name === "fromhex" || name === "maketrans") {
    if (name === "maketrans" && (object.kind === "str" || object === run.builtins.get("str")))
      return run.textMethods().get(name);
    const method = byteFactory(run, object, name);
    if (method) return method;
  }
  if (name === "as_integer_ratio" && object.kind !== "instance") {
    const method = ratioMethod(run, object);
    if (method) return method;
  }
  if (name === "to_bytes" || name === "from_bytes") {
    const method = integerBytes(run, object, name);
    if (method) return method;
  }
  if (object.kind === "int" || object.kind === "wide" || object.kind === "bool" || object.kind === "float") {
    if (name === "denominator" && object.kind !== "float") return int(1);
    if (name === "real" || (name === "numerator" && object.kind !== "float"))
      return object.kind === "bool" ? int(Number(object.value)) : object;
    if (name === "imag") return object.kind === "float" ? float(0) : int(0);
  }
  if (
    name === "__iter__" &&
    ["dict", "list", "tuple", "str", "set", "frozenset", "range", "bytes", "bytearray", "memoryview", "view"].includes(
      object.kind,
    )
  )
    return {
      kind: "builtin",
      name,
      self: object,
      call: ({ values, keywords }, node) => {
        if (values.length || keywords.size)
          return raise("TypeError", "expected 0 arguments, got " + values.length, node);
        return iteratorOf(run, object, node);
      },
    };
  if (name === "__call__" && (object.kind === "function" || object.kind === "method" || object.kind === "builtin")) {
    if (object === run.type.builtin) return run.type.cells.get(name);
    if (object.kind === "function" && object.cells.has(name)) return object.cells.get(name);
    return { kind: "builtin", name, self: object, call: (args, node) => run.call(object, args, node) };
  }
  if (name === "__new__") {
    if (object.kind === "none" || object === run.builtins.get("NoneType")) return noneNew;
    if (object.kind === "function") return object.cells.get(name) ?? functionNew;
    if (object.kind === "builtin" && object.intrinsicType && object.name === "function") return functionNew;
  }
  if (name === "__class__" && object.kind !== "instance") {
    const type = pythonType(run, object);
    if (type) return type;
  }
  if (object.kind === "range" && (name === "start" || name === "stop" || name === "step")) return object[name];
  switch (object.kind) {
    case "generic":
      return aliasAttribute(run, object, name, at);
    case "annotation":
      return annotationAttribute(run, object, name, at);
    case "module":
      if (name === "__warningregistry__" && object.origin !== "program") return object.cells.get(name);
      return moduleAttribute(run, object, name, at);
    case "class": {
      const hook = object.metaclass?.find("__getattribute__");
      const lookup =
        hook && hook !== run.type.find("__getattribute__")
          ? () => run.special(object, "__getattribute__", [str(name)], at)
          : () => classAttribute(run, object, name, at);
      if (!object.metaclass?.find("__getattr__")) return lookup();
      const found = attributeOrNone(run, object, name, at, lookup);
      return found ?? run.special(object, "__getattr__", [str(name)], at);
    }
    case "builtin":
      if (object.intrinsicType && object.name === "module") {
        const value = moduleTypeAttribute(run, name);
        if (value) return value;
      }
      if (object.name === "__annotate__") {
        const metadata = annotationMetadata(object, name);
        if (metadata) return metadata;
      }
      if (name === "__doc__" && object.doc !== undefined) return str(object.doc);
      if (name === "__module__" && object.self?.kind === "module") return str(object.self.name);
      if (name === "__repr__" && isType(object)) return builtinRepr(run, object);
      if (object.name === "__new__" && object.self?.kind === "class") {
        if (name === "__module__") return NONE;
        if (name === "__self__") return object.self.builtin ?? object.self;
        if (name === "__qualname__") return str(object.self.qualifiedName + ".__new__");
        if (name === "__doc__") return str("Create and return a new object.  See help(type) for accurate signature.");
      }
      if (object.intrinsicType || object.name === "reversed") {
        const method = iteratorAttribute(run, object, name);
        if (method) return method;
      }
      if (name === "__hash__" && isType(object)) return hashMethod(run, object.name);
      if (name === "__dict__" && object === run.type.builtin) return typeNamespace(run);
      if (name === "__init__" && object.intrinsicType && object.name === "code") return run.object.find(name);
      if (name === "__type_params__" && isType(object)) return tuple([]);
      if (name === "__self__") return object.self;
      if (object.name === "range" || object.name === "slice" || object.name === "set" || object.name === "frozenset") {
        const method = unboundMethod(run, object.name, name);
        if (method) return method;
      }
      if (name === "__qualname__") return str(object.name);
      if (name === "__module__" && isType(object) && run.builtins.get(object.name) === object) return str("builtins");
      if (name === "__module__" || name === "__reduce_ex__") {
        for (const [module, item] of run.modules) {
          if (item.kind !== "module" || item.origin !== "library" || item.cells.get(object.name) !== object) continue;
          if (name === "__module__") return str(module);
          return { kind: "builtin", name, call: () => str(object.name) };
        }
      }
      if ((name === "__mro__" || name === "__base__" || name === "__bases__") && isType(object)) {
        const order = resolutionOrder(run, object, at);
        if (name === "__mro__") return tuple(order);
        const base = order[1]!;
        return name === "__base__" ? base : tuple([base]);
      }
      if (name === "mro" && object !== run.type.builtin && isType(object))
        return { kind: "method", self: object, callee: run.type.cells.get(name) as Builtin };
      if (object.name === "list" || object.name === "bytes" || object.name === "bytearray") {
        const method = unboundMethod(run, object.name, name);
        if (method) return method;
      }
      if (object === run.builtins.get("str")) {
        const method = unboundText(run, name);
        if (method) return method;
      }
      if (object.name === "dict" && name === "fromkeys") return dictOfKeys(run);
      if (name === "__dict__" && isType(object)) return typeNamespace(run, object);
      if (name !== "__name__" && run.builtinBases.has(object)) return run.builtinBases.get(object)!.find(name);
      return name === "__name__" ? str(object.name) : undefined;
    case "code": {
      const args = object.parameters.filter((p) => !p.rest);
      switch (name) {
        case "co_flags": {
          if (object.sourceMode) return int(object.futureFlags);
          const flags =
            suspensionFlags(object) |
            (object.parameters.some((p) => p.rest === "*") ? 4 : 0) |
            (object.parameters.some((p) => p.rest === "**") ? 8 : 0) |
            (object.qualifiedName.includes(".<locals>.") ? 16 : 0);
          return int(3 | flags | object.futureFlags);
        }
        case "co_positions":
        case "co_lines":
          return codePositions(run, object, name);
        case "co_firstlineno":
          return int(object.definition.position.line);
        case "co_filename":
          return object.fileName !== undefined ? str(object.fileName) : undefined;
        case "co_name":
          return str(object.name);
        case "co_qualname":
          return str(object.qualifiedName);
        case "co_freevars":
          return tuple(object.free.map(str));
        case "co_varnames": {
          const names = [...args, ...object.parameters.filter((p) => p.rest)].map((p) => p.name);
          if (object.name === "<genexpr>") names.push(...localNames(object.body));
          return tuple(names.map(str));
        }
        case "co_argcount":
          return int(args.filter((p) => p.only !== "keyword").length);
        case "co_posonlyargcount":
          return int(args.filter((p) => p.only === "position").length);
        case "co_kwonlyargcount":
          return int(args.filter((p) => p.only === "keyword").length);
        default:
          return undefined;
      }
    }
    case "cell":
      return name === "cell_contents"
        ? (object.bindings.get(object.key) ?? raise("ValueError", "Cell is empty", at))
        : undefined;
    case "function":
      if (name === "__builtins__") return object.scope.module.builtinDict ?? run.importModule("builtins", at).dict;
      return ofFunction(run, object, name, at) ?? object.cells.get(name);
    case "method":
      if (name === "__func__") return object.callee;
      if (name === "__self__") return object.self;
      return findAttribute(run, object.callee, name, at);
    case "descriptor":
      return descriptorAttribute(run, object, name, at);
    case "dict":
      if (object.factory) {
        if (name === "default_factory") return object.factory.get(name) ?? NONE;
        if (name === "__copy__") return methodOfBuiltin(run, object, "copy");
        if (name === "__reduce__" || name === "__reduce_ex__")
          return {
            kind: "builtin",
            name,
            self: object,
            call: (_, node) => {
              const factory = object.factory!.get("default_factory") ?? NONE;
              const items = new ListObject([...object.entries()].map(([key, item]) => tuple([key, item])));
              return tuple([
                pythonType(run, object)!,
                tuple(factory.kind === "none" ? [] : [factory]),
                NONE,
                NONE,
                iteratorOf(run, items, node),
              ]);
            },
          };
        if (name === "__missing__")
          return {
            kind: "builtin",
            name,
            self: object,
            call: ({ values, keywords }, site) =>
              values.length === 1 && !keywords.size
                ? missingItem(run, object, values[0]!, site)
                : raise("TypeError", "__missing__ takes one argument", site),
          };
      }
      return object.attributes?.get(name) ?? methodOfBuiltin(run, object, name);
    case "instance": {
      const hook = object.type.find("__getattribute__");
      const fallback = object.type.find("__getattr__");
      const lookup = () =>
        hook && hook !== run.object.find("__getattribute__")
          ? run.special(object, "__getattribute__", [str(name)], at)
          : instanceAttribute(run, object, name, at);
      if (!fallback) return lookup();
      return attributeOrNone(run, object, name, at, lookup) ?? run.special(object, "__getattr__", [str(name)], at);
    }
    case "range":
      return rangeAttribute(run, object, name);
    case "memoryview":
      return viewAttribute(object, name, at) ?? methodOfBuiltin(run, object, name);
    case "super":
      return ofSuper(run, object, name, at);
    case "slice":
      return name === "start" || name === "stop" || name === "step" ? object[name] : methodOfBuiltin(run, object, name);
    default:
      return methodOfBuiltin(run, object, name);
  }
}

/** object.__getattribute__ searches descriptors and instance storage without re-entering either hook. */
export function instanceAttribute(
  run: Evaluator,
  object: Extract<Value, { kind: "instance" }>,
  name: string,
  at: Node,
): Value | undefined {
  const found = object.type.find(name);
  if (name === "__class__" && !found) return object.type;
  if (found && descriptorOf(found)?.role === "property") return bound(run, found, object, object.type, at);
  if (found instanceof Slot) return readSlot(found, object, at);
  if (isDataDescriptor(found) && found.type.find("__get__")) return bound(run, found, object, object.type, at);
  if (object instanceof Slot && found?.kind === "builtin" && name !== "__new__")
    return { kind: "method", self: object, callee: found };
  const own = object.cells.get(name);
  if (own) return own;
  if (!found && object.scalarValue && (name === "as_integer_ratio" || name === "numerator" || name === "denominator"))
    return findAttribute(run, object.scalarValue, name, at);
  const builtin = object.sequenceValue ?? object.container;
  if (builtin && !found) {
    const method = methodOfBuiltin(run, builtin, name);
    if (method) return method;
  }
  if (object.complexValue && !found) {
    const method = complexAttribute(run, object, name);
    if (method) return method;
  }
  if (object.descriptorSlots && !found) return descriptorAttribute(run, object, name, at);
  if (objectWrappers.has(name)) {
    const inherited = run.object.find(name);
    if (inherited && (!found || found === inherited)) return { kind: "method", self: object, callee: inherited };
  }
  if (found?.kind === "builtin" && name !== "__new__") {
    const base = object.iteratorValue
      ? run.builtinBases.get(run.builtins.get(object.iteratorValue.name)!)
      : object.tupleValue
        ? run.tupleBase
        : object.scalarValue?.kind === "int"
          ? run.builtinBases.get(run.builtins.get("int")!)
          : undefined;
    if (base?.find(name) === found || found === run.object.find("__getattribute__"))
      return { kind: "method", self: object, callee: found };
  }
  if (found) return bound(run, found, object, object.type, at);
  if (name === "__eq__" || name === "__ne__")
    return { kind: "method", self: object, callee: objectComparison(run, name) };
  if (name === "__reduce_ex__" || name === "__getattribute__" || name === "__init__")
    return { kind: "method", self: object, callee: run.object.find(name) as Builtin };
  return undefined;
}

function rangeAttribute(run: Evaluator, object: Range, name: string): Value | undefined {
  if (name === "__hash__") return { kind: "method", self: object, callee: hashMethod(run, "range") as Builtin };
  if (name !== "__reduce__" && name !== "__reduce_ex__") return methodOfBuiltin(run, object, name);
  return {
    kind: "builtin",
    name,
    self: object,
    call: ({ values, keywords }, node) => {
      if (values.length !== (name === "__reduce_ex__" ? 1 : 0) || keywords.size)
        return raise("TypeError", "invalid reduction arguments", node);
      return tuple([run.builtins.get("range")!, tuple([object.start, object.stop, object.step])]);
    },
  };
}

/** Special methods bypass the instance namespace and attribute hooks. */
function specialMethod(run: Evaluator, obj: Value, name: string, at: Node) {
  if (obj.kind !== "instance") return attributeIfAny(run, obj, name, at);
  const found = obj.type.find(name);
  return found && bound(run, found, obj, obj.type, at);
}

export function instanceCall(run: Evaluator, obj: Value, at: Node) {
  if (obj.kind === "instance") return specialMethod(run, obj, "__call__", at);
}

/** Both with protocols look up special methods on the type, exit first. */
export function contextMethods(run: Evaluator, obj: Value, at: Node, asyncMode = false) {
  const exitName = asyncMode ? "__aexit__" : "__exit__";
  const enterName = asyncMode ? "__aenter__" : "__enter__";
  const method = (name: string) => specialMethod(run, obj, name, at);
  const exit = method(exitName);
  const enter = exit && method(enterName);
  if (exit && enter) return { exit, enter };
  const protocol = (async: boolean) => (async ? "asynchronous " : "") + "context manager protocol";
  const alternate = method(asyncMode ? "__exit__" : "__aexit__") && method(asyncMode ? "__enter__" : "__aenter__");
  const hint = alternate
    ? " but it supports the " +
      protocol(!asyncMode) +
      ". Did you mean to use '" +
      (asyncMode ? "with" : "async with") +
      "'?"
    : "";
  return raise(
    "TypeError",
    "'" +
      typeName(obj) +
      "' object does not support the " +
      protocol(asyncMode) +
      " (missed " +
      (exit ? enterName : exitName) +
      " method)" +
      hint,
    at,
  );
}

export function pythonType(run: Evaluator, object: Value): Value | undefined {
  if (object.kind === "iterator") {
    if (machineOf(object)) return suspensionType(run, object.name);
    const type = run.builtins.get(object.name);
    return type && isType(type) ? type : run.intrinsicType(object.name);
  }
  if (object.kind === "dict" && (object.factory || object.attributes)) {
    const staged = run.modules.get("_staged");
    if (staged?.kind === "module") return staged.cells.get(typeName(object));
  }
  switch (object.kind) {
    case "annotation":
      return run.intrinsicType(typeName(object));
    case "generic":
      return aliasType;
    case "method":
      return run.intrinsicType(object.callee.kind === "builtin" ? "method-wrapper" : "method");
    case "module":
    case "cell":
    case "code":
    case "function":
    case "NotImplementedType":
    case "ellipsis":
      return run.intrinsicType(object.kind);
    case "instance":
      return object.type;
    case "class":
      return object.metaclass ?? run.builtins.get("type");
    case "builtin":
      return isType(object) ? run.builtins.get("type") : run.intrinsicType("builtin_function_or_method");
    default: {
      const type = run.builtins.get(typeName(object));
      return type && isType(type) ? type : undefined;
    }
  }
}

/** Instance dictionaries and descriptors handle their own docs. Text signatures never pass to instances. */
function metadataOwner(run: Evaluator, object: Value, name: string) {
  if (object.kind === "builtin" || object.kind === "class") return object;
  if (
    name === "__text_signature__" ||
    object.kind === "instance" ||
    object.kind === "descriptor" ||
    object.kind === "super"
  )
    return undefined;
  return pythonType(run, object);
}

const nameOf = (object: Value): string => (object.kind === "module" ? object.name : typeName(object));

/** All attributes that Python's own types have, besides those with underscores around. */
const OF_FLOAT = "as_integer_ratio conjugate imag is_integer real";
const OF_INT = `${OF_FLOAT} bit_count bit_length denominator from_bytes numerator to_bytes`;
const ATTRIBUTES: Readonly<Record<string, string>> = {
  str: "capitalize casefold center count encode endswith expandtabs find format format_map index isalnum isalpha isascii isdecimal isdigit isidentifier islower isnumeric isprintable isspace istitle isupper join ljust lower lstrip maketrans partition removeprefix removesuffix replace rfind rindex rjust rpartition rsplit rstrip split splitlines startswith strip swapcase title translate upper zfill",
  list: "append clear copy count extend index insert pop remove reverse sort",
  tuple: "count index",
  frozenset: "copy difference intersection isdisjoint issubset issuperset symmetric_difference union __iter__ __len__",
  int: OF_INT,
  bool: OF_INT,
  complex: "conjugate imag real from_number",
  float: `${OF_FLOAT} fromhex hex __getformat__`,
};

const isInPython = (object: Value, name: string): boolean => {
  if (object.kind === "str" && name.startsWith("_")) return true;
  const names = object.kind === "instance" ? undefined : ATTRIBUTES[typeName(object)];
  return !names || names.split(" ").includes(name);
};

/** Whether it is known that there is no `name`. Python has more for its own types and modules than there are here. */
function surelyLacks(object: Value, name: string): boolean {
  switch (object.kind) {
    case "module":
      return object.hasKnownExports || name === "__warningregistry__";
    case "instance":
      return object.type.hasSlot(name) || !object.type.isFromLibrary;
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
        object.kind === "method" ||
        object.kind === "cell" ||
        (object.kind === "builtin" && name === "__fspath__") ||
        /^_(?!_)/.test(name)
      );
  }
}

/** Missing user metadata is distinct from descriptors supplied by object, type and function. */
const implicitNames = new Set(
  "class delattr dict dir doc eq format ge getattribute getstate gt hash init init_subclass le lt ne new reduce reduce_ex repr setattr sizeof str subclasshook module name qualname annotations annotate bases base mro subclasses weakref defaults kwdefaults builtins code closure globals func self type_params"
    .split(" ")
    .map((key) => "__" + key + "__"),
);
const isInherited = (name: string) => implicitNames.has(name);

/** Only the library itself can hold what it has not. */
export function requirePresent(run: Evaluator, found: Value, at: Node): void {
  if (found.kind === "builtin" && found.isAbsent && !run.isInLibrary) refuse(`'${found.name}' is not supported`, at);
}

/** Undefined: the object surely has no such attribute. */
export function attributeIfAny(run: Evaluator, object: Value, name: string, at: Node): Value | undefined {
  const found = findAttribute(run, object, name, at);
  if (found) requirePresent(run, found, at);
  if (
    !found &&
    name === "__text_signature__" &&
    object.kind !== "builtin" &&
    object.kind !== "class" &&
    builtinMetadata(run, pythonType(run, object), name)
  )
    return undefined;
  if (object.kind === "builtin" && !isType(object) && (name === "__type_params__" || name === "__dict__")) return found;
  if (
    !found &&
    object.kind === "module" &&
    object.name === "builtins" &&
    (run.builtins.has(name) || !isPythonBuiltin(name))
  )
    return undefined;
  if (
    !found &&
    object.kind === "module" &&
    object.origin === "program" &&
    !object.cells.has("__getattr__") &&
    name.startsWith("__") &&
    ![
      "__class__",
      "__name__",
      "__spec__",
      "__doc__",
      "__loader__",
      "__file__",
      "__cached__",
      "__builtins__",
      "__annotations__",
    ].includes(name)
  )
    return undefined;
  if (
    (name === "__get__" || name === "__set__" || name === "__delete__") &&
    !descriptorOf(object) &&
    !(object instanceof Slot) &&
    object.kind !== "dynamic"
  )
    return found;
  if (name === "__annotate__" && (object === run.object || object.kind === "builtin")) return found;
  if (name.startsWith("st_") && (object.kind === "class" || object.kind === "instance")) {
    const posix = run.modules.get("posix");
    const type = object.kind === "class" ? object : object.type;
    if (posix?.kind === "module" && type === posix.cells.get("stat_result")) return found;
  }
  if (name === "__module__" && !["class", "instance", "function", "method", "builtin", "dynamic"].includes(object.kind))
    return found;
  if (
    name === "__next__" &&
    ["dict", "set", "frozenset", "range", "str", "bytes", "bytearray", "memoryview"].includes(object.kind)
  )
    return found;
  if (
    object.kind === "instance" &&
    ((name === "__notes__" && object.type.order.includes(run.builtins.get("BaseException") as ClassObject)) ||
      (!name.startsWith("__") &&
        (object.type === run.builtins.get("Exception") || object.type === run.builtins.get("BaseException"))))
  )
    return found;
  if (
    (name === "__copy__" || name === "__deepcopy__") &&
    (isSet(object) || object.kind === "slice" || (object.kind === "dict" && object.factory))
  )
    return found;
  if (
    name === "__getitem__" &&
    object.kind === "builtin" &&
    ["int", "bool", "float", "complex", "set", "frozenset", "object", "NoneType"].includes(object.name)
  )
    return found;
  if (name === "__index__" && object.kind !== "class" && object.kind !== "builtin" && object.kind !== "module")
    return found;
  if (name === "__length_hint__" && (isType(object) || object.kind === "iterator")) return found;
  if (name === "__origin__" && isType(object)) return found;
  if (
    object.kind === "builtin" &&
    isType(object) &&
    ["__enter__", "__exit__", "__aenter__", "__aexit__"].includes(name)
  )
    return found;
  if (object.kind === "function" && ["__func__", "__text_signature__"].includes(name)) return found;
  if (name === "__wrapped__" && object.kind !== "dynamic") return found;
  if (object.kind === "module" && (moduleMetadata.has(name) || name === "__name__")) return found;
  if (name === "__dataclass_fields__" || name === "__dataclass_params__" || name === "__set_name__") return found;
  if (name === "__isabstractmethod__" || name === "__abstractmethods__") return found;
  // Names belong to functions and classes. Instances may supply their own
  // through ordinary lookup, but do not inherit them from type.
  if (
    object.kind === "instance" &&
    (name === "__name__" || name === "__qualname__" || name === "__weakref__" || name === "__dict__")
  )
    return found;
  if (!found && machineOf(object) && !suspensionNames(typeName(object)).includes(name)) return undefined;
  if (!found && ((!surelyLacks(object, name) && isInPython(object, name)) || isInherited(name)))
    refuse(`'${nameOf(object)}.${name}' is not supported`, at);
  return found;
}

/** An `AttributeError` that the program raises for the name means that there is none. */
export function attributeOrNone(
  run: Evaluator,
  object: Value,
  attribute: string,
  at: Node,
  lookup = attributeIfAny,
): Value | undefined {
  try {
    return lookup(run, object, attribute, at);
  } catch (error) {
    if (error instanceof Raised && error.exception === "AttributeError") return undefined;
    if (error instanceof Ended) refuse("an exception with a text known only at run time is not supported here", at);
    throw error;
  }
}

export const attributeOf = (run: Evaluator, object: Value, name: string, at: Node): Value =>
  attributeIfAny(run, object, name, at) ??
  raiseInstance(
    run,
    "AttributeError",
    object.kind === "module"
      ? `${moduleLabel(object)} has no attribute '${name}'`
      : `${object.kind === "class" ? `type object '${object.name}'` : `'${typeName(object)}' object`} has no attribute '${name}'`,
    at,
    { name: str(name), obj: object },
  );

/** Writes to a slot, property or data descriptor bypass the instance dictionary. */
export function interceptsWrite(found: Value | undefined): boolean {
  return found instanceof Slot || isDataDescriptor(found) || descriptorOf(found)?.role === "property";
}

export function setAttribute(run: Evaluator, object: Value, name: string | Value, value: Value, at: Node): void {
  const key = typeof name === "string" ? str(name) : name;
  if (key.kind === "dynamic") refuse("only a name known at compile time is supported here", at);
  if (key.kind !== "str" && !(key.kind === "instance" && key.strValue))
    raiseInstance(run, "TypeError", "attribute name must be string, not '" + typeName(key) + "'", at);
  changeWith(run, "__setattr__", object, [key, value], at);
}

export function deleteAttribute(run: Evaluator, object: Value, name: string, at: Node): void {
  changeWith(run, "__delattr__", object, [str(name)], at);
}

/** Call the method of the object's class, or else that of `object`. */
function changeWith(run: Evaluator, method: string, object: Value, args: readonly Value[], at: Node): void {
  if (object.kind === "builtin" && isType(object))
    raise("TypeError", "cannot set attributes of immutable type '" + object.name + "'", at);
  if (!run.special(object, method, args, at))
    run.call(run.object.cells.get(method)!, { values: [object, ...args], keywords: new Map() }, at);
}

/** The names of the classes behind `owner` in the order of `self`'s. */
function ofSuper(run: Evaluator, { self, owner }: Super, name: string, at: Node): Value | undefined {
  // `self` is a class in a class method, in `__new__` and in the methods of a metaclass.
  const type = self.kind === "instance" ? self.type : (self as ClassObject);
  const { order } = type.order.includes(owner) ? type : type.metaclass!;
  for (const base of [...order.slice(order.indexOf(owner) + 1), run.object]) {
    const found =
      base.cells.get(name) ??
      (name === "__hash__" && (base.builtin || base === run.object) ? hashMethod(run, base.name) : undefined);
    if (found && name === "__new__") return found;
    if (found?.kind === "builtin") return { kind: "method", self, callee: found };
    if (found) return bound(run, found, self, type, at);
  }
  return undefined;
}

export function isInstanceOf(run: Evaluator, value: Value, type: Value, at: Node): boolean {
  if (type.kind === "generic")
    return raise("TypeError", "isinstance() argument 2 cannot be a parameterized generic", at);
  if (type.kind === "tuple" || (type.kind === "annotation" && type.union))
    return (type.kind === "tuple" ? type.items : type.union!).some((each) => isInstanceOf(run, value, each, at));
  if (type.kind === "class") return isKnownInstance(run, value, type, at);
  if (type.kind === "instance" && type.type.find("__instancecheck__")) {
    const answer = run.special(type, "__instancecheck__", [value], at)!;
    return answer.kind === "bool" ? answer.value : refuse("this __instancecheck__ is not supported", at);
  }
  if (type.kind !== "builtin" || !isType(type))
    return raise("TypeError", "isinstance() arg 2 must be a type, a tuple of types, or a union", at);
  return (
    (type.intrinsicType
      ? pythonType(run, value) === type
      : value.kind !== "instance" && typeName(value) === type.name) ||
    (type.name === "dict" && value.kind === "dict") ||
    (type.name === "int" && value.kind !== "instance" && typeName(value) === "bool") ||
    (type.name === "type" && (value.kind === "class" || (value.kind === "builtin" && isType(value)))) ||
    (value.kind === "instance" && (isSubclass(value.type, type) || reportedInstance(run, value, type, at)))
  );
}

/** A class of the library that extends one of Python's own types names that as `_extends`. */
export const isSubclass = (type: ClassObject, wanted: Value): boolean =>
  wanted.kind === "class"
    ? type.order.includes(wanted)
    : wanted.kind === "builtin" &&
      type.order.some(({ builtin, cells }) => builtin === wanted || cells.get("_extends") === wanted);

export function isSubclassOf(run: Evaluator, type: Value, wanted: Value, at: Node): boolean {
  if (wanted.kind === "generic")
    return raise("TypeError", "issubclass() argument 2 cannot be a parameterized generic", at);
  if (wanted.kind === "annotation" && wanted.union)
    return wanted.union.some((each) => isSubclassOf(run, type, each, at));
  if (wanted.kind === "tuple") return wanted.items.some((each) => isSubclassOf(run, type, each, at));
  const check = wanted.kind === "class" && run.special(wanted, "__subclasscheck__", [type], at);
  if (check) return isKnownTrue(run, check, at);
  if (!isType(wanted))
    return raise("TypeError", "issubclass() arg 2 must be a class, a tuple of classes, or a union", at);
  if (wanted === run.object && isType(type)) return true;
  if (type.kind === "class") return isSubclass(type, wanted);
  if (type.kind !== "builtin" || !isType(type)) return raise("TypeError", "issubclass() arg 1 must be a class", at);
  return resolutionOrder(run, type, at).includes(wanted);
}

/** Proxy objects can report a different class. The physical type still wins on an exact match. */
function reportedInstance(run: Evaluator, value: Value, type: Value, at: Node): boolean {
  if (value.kind !== "instance" || !value.type.find("__class__")) return false;
  const reported = attributeOrNone(run, value, "__class__", at);
  return !!reported && isType(reported) && isSubclassOf(run, reported, type, at);
}

/** The metaclass can have an answer of its own. */
function isKnownInstance(run: Evaluator, value: Value, type: ClassObject, at: Node): boolean {
  if (value.kind === "iterator" && pythonType(run, value) === type) return true;
  const answer = run.special(type, "__instancecheck__", [value], at);
  return answer ? isKnownTrue(run, answer, at) : hasClass(value, type) || reportedInstance(run, value, type, at);
}

function sequenceSlot(run: Evaluator, object: Value, name: string): Value | undefined {
  if (object.kind === "slice") {
    if (name === "__hash__") return { kind: "method", self: object, callee: hashMethod(run, "slice") as Builtin };
    if (name === "__repr__")
      return { kind: "method", self: object, callee: builtinRepr(run, run.builtins.get("slice") as Builtin) };
    if (name === "__reduce__" || name === "__reduce_ex__")
      return {
        kind: "builtin",
        name,
        self: object,
        call: ({ values, keywords }, node) => {
          const extended = name === "__reduce_ex__";
          const method = extended ? "object.__reduce_ex__" : "slice.__reduce__";
          if (keywords.size) return raise("TypeError", method + "() takes no keyword arguments", node);
          if (values.length !== Number(extended)) {
            const arity = extended ? "exactly one argument" : "no arguments";
            return raise("TypeError", `${method}() takes ${arity} (${values.length} given)`, node);
          }
          if (extended) cInteger(run, values[0]!, node);
          return tuple([run.builtins.get("slice")!, tuple(sliceParts(object))]);
        },
      };
  }
  if (
    name === "__getitem__" &&
    ["str", "tuple", "list", "dict", "bytes", "bytearray", "memoryview", "range"].includes(object.kind)
  )
    return {
      kind: "builtin",
      name,
      self: object,
      call: ({ values, keywords }, node) => {
        if (values.length !== 1 || keywords.size)
          return raise("TypeError", "__getitem__() takes exactly one argument", node);
        return itemOf(run, object, values[0]!, node);
      },
    };
}
