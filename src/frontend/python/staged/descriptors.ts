// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The wrapped functions of property, classmethod, staticmethod and their subclasses. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { findAttribute } from "./attributes.js";
import type { Evaluator } from "./evaluator.js";
import { classWith } from "./objects.js";
import { isKnownTrue } from "./operators.js";
import { checkArguments, takes } from "./signatures.js";
import { bool, Cells, type ClassObject, type Descriptor, Instance, NONE, type Value } from "./values.js";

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
  const { role, callee, setter, deleter, doc } = wrapped;
  if (name === "__isabstractmethod__") {
    const abstract = (fn: Value | undefined) => {
      const marker = fn && findAttribute(run, fn, name, at);
      return marker !== undefined && isKnownTrue(run, marker, at);
    };
    return bool(abstract(callee) || abstract(setter) || abstract(deleter));
  }
  if (role !== "property") {
    if (name === "__func__" || name === "__wrapped__") return callee;
    if (name === "__name__" || name === "__qualname__") return findAttribute(run, callee, name, at);
    return undefined;
  }
  if (name === "fget") return callee;
  if (name === "fset") return setter ?? NONE;
  if (name === "fdel") return deleter ?? NONE;
  if (name === "__doc__" && doc) return doc;
  const index = ["getter", "setter", "deleter"].indexOf(name);
  if (index === -1) return undefined;
  return {
    kind: "builtin",
    name,
    self: object,
    call: (args, node) => {
      checkArguments(name, takes(1, undefined), args, node);
      const values = [callee, setter ?? NONE, deleter ?? NONE, doc ?? NONE];
      values[index] = args.values[0]!;
      const type = object.kind === "instance" ? object.type : run.builtins.get(role)!;
      return run.call(type, { values, keywords: new Map() }, node);
    },
  };
}
