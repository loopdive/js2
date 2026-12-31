// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A class keeps the declaration itself but fixes the layout at type creation. */
import { refuse } from "../diagnostics.js";
import { privateName } from "../names.js";
import type { Node } from "../syntax.js";
import { testText } from "../unicode.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { classWith } from "./objects.js";
import { takes } from "./signatures.js";
import { type ClassObject, type Value, typeName, type Instance, Slot, str, NONE, Cells } from "./values.js";

function spelling(value: Value): string | undefined {
  return value.kind === "str" ? value.value : value.kind === "instance" ? value.strValue?.value : undefined;
}

function slotsOf(run: Evaluator, type: ClassObject, declaration: Value, at: Node): ReadonlySet<string> {
  const members = spelling(declaration) === undefined ? run.iterate(declaration, at) : [declaration];
  const variable = type.variableBase;
  if (variable && members.length)
    return raise("TypeError", `nonempty __slots__ not supported for subtype of '${variable.name}'`, at);
  const slots = new Set<string>();
  for (const member of members) {
    const name = spelling(member);
    if (name === undefined) return raise("TypeError", `__slots__ items must be strings, not '${typeName(member)}'`, at);
    if (!testText(name, "isidentifier")) return raise("TypeError", "__slots__ must be identifiers", at);
    const key = privateName(type.name, name);
    if (key === "__dict__" || key === "__weakref__") {
      if (slots.has(key) || type.bases.some((base) => (key === "__dict__" ? base.hasDict : base.hasWeakRef)))
        return raise("TypeError", `${key} slot disallowed: we already got one`, at);
    } else if (type.hasSlot(key)) return refuse("shadowed slots are not supported", at);
    if (type.cells.has(key)) return raise("ValueError", "'" + key + "' in __slots__ conflicts with class variable", at);
    slots.add(key);
  }
  return slots;
}

/** Ordinary slots are data descriptors. The descriptor keeps its original owner
 * and storage key even when copied onto a different class. */
export function installSlots(run: Evaluator, type: ClassObject, declaration: Value, at: Node): void {
  type.slots = slotsOf(run, type, declaration, at);
  for (const name of type.slots) {
    if (name === "__dict__" || name === "__weakref__") continue;
    const descriptor = new Slot(run.memberType, type, name);
    descriptor.cells.set("__name__", str(name));
    descriptor.cells.set("__objclass__", type);
    descriptor.cells.set("__qualname__", str(type.qualifiedName + "." + name));
    descriptor.cells.set("__doc__", NONE);
    type.cells.set(name, descriptor);
  }
}

function receiver(slot: Slot, value: Value, at: Node): Instance {
  if (value.kind === "instance" && value.type.order.includes(slot.owner)) return value;
  return raise(
    "TypeError",
    "descriptor '" +
      slot.member +
      "' for '" +
      slot.owner.name +
      "' objects doesn't apply to a '" +
      typeName(value) +
      "' object",
    at,
  );
}

export function readSlot(slot: Slot, value: Value, at: Node): Value | undefined {
  return receiver(slot, value, at).slotValues?.get(slot.member);
}

export function writeSlot(run: Evaluator, slot: Slot, value: Value, item: Value | undefined, at: Node): Value {
  const self = receiver(slot, value, at);
  if (item) run.heap.set((self.slotValues ??= new Cells()), slot.member, item);
  else if (self.slotValues?.has(slot.member)) run.heap.delete(self.slotValues, slot.member);
  else return raise("AttributeError", slot.member, at);
  return NONE;
}

export function memberType(run: Evaluator): ClassObject {
  function descriptor(value: Value | undefined, at: Node) {
    return value instanceof Slot ? value : raise("TypeError", "expected a member descriptor", at);
  }
  return classWith(run, "member_descriptor", {
    __new__: takes([1, Infinity], (_, __, at) => raise("TypeError", "cannot create 'member_descriptor' instances", at)),
    __get__: takes([2, 3], (_, [self, obj, owner], at) => {
      const slot = descriptor(self, at);
      if (obj?.kind === "none")
        return !owner || owner.kind === "none" ? raise("TypeError", "__get__(None, None) is invalid", at) : slot;
      return (
        readSlot(slot, obj!, at) ??
        raise("AttributeError", "'" + typeName(obj!) + "' object has no attribute '" + slot.member + "'", at)
      );
    }),
    __set__: takes(3, (run, [self, obj, item], at) => writeSlot(run, descriptor(self, at), obj!, item, at)),
    __delete__: takes(2, (run, [self, obj], at) => writeSlot(run, descriptor(self, at), obj!, undefined, at)),
    __repr__: takes(1, (_, [self], at) => {
      const slot = descriptor(self, at);
      return str("<member '" + slot.member + "' of '" + slot.owner.name + "' objects>");
    }),
  });
}
