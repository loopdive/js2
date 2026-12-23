// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { GlobalDef } from "../../../wasm/model/module-records.js";

/** Only an immutable global that constructs the exact hashed string is a stable key identity. */
export function literalPropertyKey(global: GlobalDef | undefined, hashedString: number): boolean {
  const make = global?.init.at(-1);
  return !global?.mutable && make?.op === "struct.new" && make.typeIdx === hashedString;
}

/** Decode the canonical hashed WTF-16 initializer. The key is private and
 * the length/offset are fixed, while the cache fields are independently mutable. */
export function nativeWtf16LiteralData(global: GlobalDef | undefined, hashedString: number) {
  if (!global || !literalPropertyKey(global, hashedString)) return;
  const [length, offset] = global.init;
  if (
    length?.op !== "i32.const" ||
    !Number.isSafeInteger(length.value) ||
    length.value < 0 ||
    offset?.op !== "i32.const" ||
    offset.value !== 0 ||
    global.init.length !== length.value + 9
  )
    return;
  const chars = global.init.slice(2, 2 + length.value);
  const data = global.init[length.value + 2];
  const [hash, hint, ...cache] = global.init.slice(length.value + 3, -1);
  if (
    data?.op !== "array.new_fixed" ||
    data.length !== length.value ||
    hash?.op !== "i32.const" ||
    hint?.op !== "i32.const" ||
    hint.value !== 0 ||
    cache.length !== 3 ||
    !cache.every((op) => op.op === "ref.null" || op.op === "ref.null.eq") ||
    !chars.every(
      (op): op is Extract<Instr, { op: "i32.const" }> =>
        op.op === "i32.const" && Number.isInteger(op.value) && op.value >= 0 && op.value <= 65535,
    )
  )
    return;
  return { data, chars };
}

type KeyModule = { readonly globals: readonly GlobalDef[] };
type KeyLayout = { readonly propEntry: number; readonly hashedString: number };

// Provenance belongs to this exact instruction, not a local number, field
// offset, or helper name. Rewriters that replace a store drop its proof.
// The private cache never adds a property to the Wasm instruction model.
const storeKeys = new WeakMap<Instr, { key: number; name: string; type: number }>();

export function literalName(global: GlobalDef | undefined, slots: KeyLayout) {
  const data = nativeWtf16LiteralData(global, slots.hashedString);
  return data?.chars.map((c) => String.fromCharCode(c.value)).join("");
}

/** Emit a fresh payload assignment. Pass a key only where the store plan
 * establishes the destination descriptor's own literal key on every path. */
export function descriptorValueStore(mod: KeyModule, slots: KeyLayout, key?: number): Instr {
  const store: Instr = { op: "struct.set", typeIdx: slots.propEntry, fieldIdx: PROP_ENTRY_FIELD.value };
  if (key !== undefined) {
    const name = literalName(mod.globals[key], slots);
    if (name !== undefined) storeKeys.set(store, { key, name, type: slots.propEntry });
  }
  return store;
}

/** Query before type/global renumbering. Unknown includes generic writes,
 * flag mutations, cloned instructions and changed or nonliteral keys. */
export function descriptorStoreKey(mod: KeyModule, op: Instr, slots: KeyLayout): string | undefined {
  if (op.op !== "struct.set" || op.typeIdx !== slots.propEntry || op.fieldIdx !== PROP_ENTRY_FIELD.value) return;
  const proof = storeKeys.get(op);
  if (!proof || proof.type !== op.typeIdx) return;
  if (literalName(mod.globals[proof.key], slots) === proof.name) return proof.name;
}
