// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Whether an object has the internal slots of a native Date or collection, whatever its prototype says. The Prepared
// path's self-checks ask this of every object they walk (#7380).
//
// In plain JavaScript only a native method can tell, by throwing on an object without the slot: one thrown error per
// kind asked, which was three quarters of a compile with the checks on (#8704). Node answers without an error. The
// methods are captured at load, so a later replacement of a public intrinsic changes no answer.

type SlotTest = (value: object) => boolean;

function throwingProbe(method: (this: never, ...args: never[]) => unknown): SlotTest {
  const { apply } = Reflect;
  return (value) => {
    try {
      apply(method, value, [value]);
      // The method ran, so the slot is there, whatever it answered.
      return true;
    } catch (error) {
      // Only the method's incompatible-receiver error means "no such slot"; an exhausted stack does not.
      if (!(error instanceof TypeError)) throw error;
      return false;
    }
  };
}

type NodeTypes = Readonly<Record<"isDate" | "isMap" | "isSet" | "isWeakMap" | "isWeakSet", SlotTest>>;

const nodeTypes = (
  globalThis as { process?: { getBuiltinModule?: (id: string) => { readonly types: NodeTypes } | undefined } }
).process?.getBuiltinModule?.("node:util")?.types;

/** The slot tests of the host, or those of plain JavaScript where `process.getBuiltinModule` is missing. */
const tests: { readonly date: SlotTest; readonly collections: readonly SlotTest[] } = nodeTypes
  ? {
      date: nodeTypes.isDate,
      collections: [nodeTypes.isMap, nodeTypes.isSet, nodeTypes.isWeakMap, nodeTypes.isWeakSet],
    }
  : {
      date: throwingProbe(Date.prototype.getTime),
      collections: [Map, Set, WeakMap, WeakSet].map((kind) => throwingProbe(kind.prototype.has)),
    };

export const hasDateSlot: SlotTest = tests.date;

export function hasCollectionSlot(value: object): boolean {
  for (let index = 0; index < tests.collections.length; index++) if (tests.collections[index]!(value)) return true;
  return false;
}
