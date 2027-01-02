// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The wrapped functions of property, classmethod, staticmethod and their subclasses. */
import { raise } from "./errors.js";
import type { Call } from "./builtins.js";
import type { Signature } from "./signatures.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { findAttribute } from "./attributes.js";
import type { Evaluator } from "./evaluator.js";
import { classWith } from "./objects.js";
import { isKnownTrue } from "./operators.js";
import { checkArguments, takes } from "./signatures.js";
import { bool, Cells, type ClassObject, type Descriptor, Instance, NONE, typeName, type Value } from "./values.js";

/** A Python data descriptor takes precedence over the instance dictionary. */
export function isDataDescriptor(value: Value | undefined): value is Instance {
  return value?.kind === "instance" && !!(value.type.find("__set__") || value.type.find("__delete__"));
}

export function changeDescriptor(
  run: Evaluator,
  found: Value | undefined,
  self: Value,
  value: Value | undefined,
  at: Node,
  attribute: string,
): boolean {
  const prop = descriptorOf(found);
  if (prop?.role === "property") {
    const hook = found?.kind === "instance" && found.type.find(value ? "__set__" : "__delete__");
    if (!hook || hook.kind === "builtin") {
      writeProperty(run, prop, self, value, at, attribute);
      return true;
    }
  }
  if (!isDataDescriptor(found)) return false;
  const name = value ? "__set__" : "__delete__";
  if (!run.special(found, name, value ? [self, value] : [self], at)) raise("AttributeError", name, at);
  return true;
}

function writeProperty(
  run: Evaluator,
  property: Value,
  self: Value,
  value: Value | undefined,
  at: Node,
  name?: string,
): Value {
  const prop = descriptorOf(property);
  if (prop?.role !== "property") return raise("TypeError", "expected a property", at);
  const fn = value ? prop.setter : prop.deleter;
  if (!fn || fn.kind === "none") {
    const label = name ? "property '" + name + "' of '" + typeName(self) + "' object" : "property";
    return raise("AttributeError", label + " has no " + (value ? "setter" : "deleter"), at);
  }
  run.call(fn, { values: value ? [self, value] : [self], keywords: new Map() }, at);
  return NONE;
}

const propertyChanges: Readonly<Record<string, Signature<Call>>> = {
  __set__: takes(3, (run, [prop, obj, value], at) => writeProperty(run, prop!, obj!, value!, at)),
  __delete__: takes(2, (run, [prop, obj], at) => writeProperty(run, prop!, obj!, undefined, at)),
};

export function descriptor(role: Descriptor["role"]): Signature<Call> {
  if (role !== "property") return takes(1, (_, values) => ({ kind: "descriptor", role, callee: values[0]! }));
  const params = ["fget", "fset", "fdel", "doc"];
  return takes(
    [0, 4],
    (run, values, at, keywords) => {
      for (let i = 0; i < values.length; i++)
        if (keywords.has(params[i]!))
          return raise(
            "TypeError",
            `argument for property() given by name ('${params[i]}') and position (${i + 1})`,
            at,
          );
      const [callee = NONE, setter, deleter, doc] = params.map((key, i) => values[i] ?? keywords.get(key));
      const text = doc && doc.kind !== "none" ? doc : (findAttribute(run, callee, "__doc__", at) ?? NONE);
      return {
        kind: "descriptor",
        role,
        callee,
        setter,
        deleter,
        getterDoc: !doc || doc.kind === "none",
        metadata: new Cells([["__doc__", text]]),
      };
    },
    ...params,
  );
}

export function descriptorOf(value: Value | undefined): Descriptor | undefined {
  const wrapped = value?.kind === "instance" ? value.descriptorSlots?.get("wrapped") : value;
  return wrapped?.kind === "descriptor" ? wrapped : undefined;
}

/** Separate allocation from initialization so a subclass can run code before super().__init__. */
export function descriptorBases(run: Evaluator): ReadonlyMap<Value, ClassObject> {
  const result = new Map<Value, ClassObject>();
  for (const role of ["property", "classmethod", "staticmethod"] as const) {
    const builtin = run.builtins.get(role)!;
    const base: ClassObject = classWith(
      run,
      role,
      {
        ...(role === "property" ? propertyChanges : {}),
        __get__: takes([2, 3], (run, [descriptor, self, owner], at) => {
          if (descriptorOf(descriptor)?.role !== role) return raise("TypeError", "expected a " + role, at);
          const getter = findAttribute(run, descriptor!, "__get__", at);
          if (!getter) return refuse("unbound descriptor has no getter", at);
          return run.call(getter, { values: owner ? [self!, owner] : [self!], keywords: new Map() }, at);
        }),
        __new__: takes(
          [1, Infinity],
          (_, [type], at) => {
            if (type?.kind !== "class" || !type.order.includes(base))
              return refuse(`${role}.__new__() needs a subclass of ${role}`, at);
            return new Instance(type, undefined, new Cells());
          },
          "**",
        ),
        __init__: takes([1, 5], (run, [self, ...args], at) => {
          if (self?.kind !== "instance" || !self.descriptorSlots || !self.type.order.includes(base))
            return refuse(`${role}.__init__() needs an instance of ${role}`, at);
          const wrapped = run.call(builtin, { values: args, keywords: new Map() }, at);
          run.heap.set(self.descriptorSlots, "wrapped", wrapped);
          return NONE;
        }),
      },
      [run.object],
    );
    base.builtin = builtin;
    result.set(builtin, base);
  }
  return result;
}

export function descriptorAttribute(
  run: Evaluator,
  object: Descriptor | Instance,
  name: string,
  at: Node,
): Value | undefined {
  const wrapped = descriptorOf(object);
  if (!wrapped) return undefined;
  const { role, callee, setter, deleter } = wrapped;
  const doc = wrapped.metadata?.get("__doc__") ?? NONE;
  if (name === "__isabstractmethod__") {
    const abstract = (fn: Value | undefined) => {
      const marker = fn && findAttribute(run, fn, name, at);
      return marker !== undefined && isKnownTrue(run, marker, at);
    };
    return bool(abstract(callee) || abstract(setter) || abstract(deleter));
  }
  if (role !== "property") {
    if (name === "__func__" || name === "__wrapped__") return callee;
    if (
      [
        "__name__",
        "__qualname__",
        "__module__",
        "__doc__",
        "__annotations__",
        "__annotate__",
        "__type_params__",
      ].includes(name)
    )
      return findAttribute(run, callee, name, at);
    return undefined;
  }
  if (name === "__set__" || name === "__delete__")
    return { kind: "method", self: object, callee: run.builtinBases.get(run.builtins.get("property")!)!.find(name)! };
  if (name === "fget") return callee;
  if (name === "fset") return setter ?? NONE;
  if (name === "fdel") return deleter ?? NONE;
  if (name === "__doc__") return doc;
  const index = ["getter", "setter", "deleter"].indexOf(name);
  if (index === -1) return undefined;
  return {
    kind: "builtin",
    name,
    self: object,
    call: (args, node) => {
      checkArguments(name, takes(1, undefined), args, node);
      const values = [callee, setter ?? NONE, deleter ?? NONE, wrapped.getterDoc ? NONE : doc];
      values[index] = args.values[0]!;
      const type = object.kind === "instance" ? object.type : run.builtins.get(role)!;
      return run.call(type, { values, keywords: new Map() }, node);
    },
  };
}
