// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { FuncTypeDef, GlobalDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PackedFunction, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

/** Only an immutable global that constructs the exact hashed string is a stable key identity. */
export function literalPropertyKey(global: GlobalDef<NeutralInstr> | undefined, hashedString: number): boolean {
  const make = global?.init.at(-1);
  return !global?.mutable && make?.op === "record.new" && make.type === hashedString;
}

/** Decode the canonical hashed WTF-16 initializer. The key is private and
 * the length/offset are fixed, while the cache fields are independently mutable. */
export function nativeWtf16LiteralData(global: GlobalDef<NeutralInstr> | undefined, hashedString: number) {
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
    data?.op !== "sequence.new_fixed" ||
    data.length !== length.value ||
    hash?.op !== "i32.const" ||
    hint?.op !== "i32.const" ||
    hint.value !== 0 ||
    cache.length !== 3 ||
    !cache.every((op) => op.op === "object.null") ||
    !chars.every(
      (op): op is Extract<NeutralInstr, { op: "i32.const" }> =>
        op.op === "i32.const" && Number.isInteger(op.value) && op.value >= 0 && op.value <= 65535,
    )
  )
    return;
  return { data, chars };
}

type KeyModule = { readonly globals: readonly GlobalDef<NeutralInstr>[] };
type KeyLayout = { readonly propEntry: number; readonly hashedString: number };

// Provenance belongs to this exact instruction, not a local number, field
// offset, or helper name. Rewriters that replace a store drop its proof.
// The private cache never adds a property to the Wasm instruction model.
const storeKeys = new WeakMap<NeutralInstr, { key: number; name: string; type: number }>();

export function literalName(global: GlobalDef<NeutralInstr> | undefined, slots: KeyLayout) {
  const data = nativeWtf16LiteralData(global, slots.hashedString);
  return data?.chars.map((c) => String.fromCharCode(c.value)).join("");
}

/** Emit a fresh payload assignment. Pass a key only where the store plan
 * establishes the destination descriptor's own literal key on every path. */
export function descriptorValueStore(mod: KeyModule, slots: KeyLayout, key?: number): NeutralInstr {
  const store: NeutralInstr = { op: "record.set", type: slots.propEntry, field: PROP_ENTRY_FIELD.value };
  if (key !== undefined) {
    const name = literalName(mod.globals[key], slots);
    if (name !== undefined) storeKeys.set(store, { key, name, type: slots.propEntry });
  }
  return store;
}

/** Query before type/global renumbering. Unknown includes generic writes,
 * flag mutations, cloned instructions and changed or nonliteral keys. */
export function descriptorStoreKey(mod: KeyModule, op: NeutralInstr, slots: KeyLayout): string | undefined {
  if (op.op !== "record.set" || op.type !== slots.propEntry || op.field !== PROP_ENTRY_FIELD.value) return;
  const proof = storeKeys.get(op);
  if (!proof || proof.type !== op.type) return;
  if (literalName(mod.globals[proof.key], slots) === proof.name) return proof.name;
}

/**
 * The literal property key that a row of a function of `mod` loads, itself or through a local for which the writes of the
 * function say all. The same for instruction objects is `literalLocals` in `receiver-helper-sites.ts`.
 */
export function literalKeyRows(mod: PackedStorage, hashedString: number) {
  const { code } = mod;
  const signatures = indexPhysicalTypes(mod.types).entries;
  /** The global that every write of a local loads, if it is one. */
  const writtenKeys = (root: number) => {
    const locals = new Map<number, number | undefined>();
    for (const list of code.innerFirst(root))
      for (let [start, row] = [code.start(list), code.start(list)]; row < code.end(list); row++) {
        if (!code.is(row, "local.set") && !code.is(row, "local.tee")) continue;
        const local = code.word(row, 0);
        const global = row > start && code.is(row - 1, "global.get") ? code.word(row - 1, 0) : undefined;
        locals.set(local, !locals.has(local) || locals.get(local) === global ? global : undefined);
      }
    return locals;
  };
  return ({ typeIdx, list }: PackedFunction) => {
    const { params } = signatures[typeIdx]!.definition as FuncTypeDef;
    let locals: ReturnType<typeof writtenKeys> | undefined;
    return (row: number): number | undefined => {
      let global: number | undefined;
      if (code.is(row, "global.get")) global = code.word(row, 0);
      // A parameter can hold another key than the function's writes to it say.
      else if (code.is(row, "local.get") && code.word(row, 0) >= params.length)
        global = (locals ??= writtenKeys(list)).get(code.word(row, 0));
      if (global === undefined) return;
      return literalPropertyKey((mod.globals as GlobalDef<NeutralInstr>[])[global], hashedString) ? global : undefined;
    };
  };
}
