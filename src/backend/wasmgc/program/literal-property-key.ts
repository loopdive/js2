// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { ArrayReadSlots } from "../resources/native-realm-arrays.js";
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import { localOrigins, resolve, type Site } from "./local-origins.js";
import type { FuncTypeDef, GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PackedFunction, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { writtenLocal } from "../../../wasm/physical/packed-lists.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

/** Only an immutable global that constructs the exact hashed string is a stable key identity. */
export function literalPropertyKey(global: GlobalDef<NeutralInstr> | undefined, hashedString: number): boolean {
  const make = global?.init.at(-1);
  return !global?.mutable && make?.op === "record.new" && make.type === hashedString;
}

/** A direct global, or a scratch save separated from the key only by a
 * receiver load. Other writes to the scratch local cannot reach this use. */
export function adjacentLiteralKey(ops: readonly NeutralInstr[], at: number) {
  const key = ops[at];
  if (key?.op !== "local.get") return key?.op === "global.get" ? key : undefined;
  const save = ops[at - 2],
    value = ops[at - 3];
  if (
    ops[at - 1]?.op === "local.get" &&
    save?.op === "local.set" &&
    save.index === key.index &&
    value?.op === "global.get"
  )
    return value;
}

/** Resolve a key saved before a nested slow arm. The sole write must
 * precede the use in the same list or dominate its enclosing instruction.
 * A shared child may also be entered without that write. */
export function literalKeyAt(fn: WasmFunction<NeutralInstr>) {
  let origins: ReturnType<typeof localOrigins> | undefined;
  let parents: WeakMap<NeutralInstr[], Site | null> | undefined;
  function parentSites() {
    const sites = new WeakMap<NeutralInstr[], Site | null>();
    const lists = new Set([fn.body]);
    for (const ops of lists) {
      for (const [i, op] of ops.entries()) {
        walkChildren(op, (child) => {
          sites.set(child, lists.has(child) ? null : [ops, i]);
          lists.add(child);
        });
      }
    }
    return sites;
  }
  return (ops: NeutralInstr[], at: number) => {
    const adjacent = adjacentLiteralKey(ops, at);
    const key = ops[at];
    if (adjacent || key?.op !== "local.get") return adjacent;
    const site = (origins ??= localOrigins(fn)).definition(key);
    const literal = resolve(site);
    if (!site || literal?.op !== "global.get") return;
    while (ops !== site[0]) {
      const parent = (parents ??= parentSites()).get(ops);
      if (!parent) return;
      [ops, at] = parent;
    }
    if (site[1] + 1 < at) return literal;
  };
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
  return { data, chars, hash };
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

/** Look through a dominating local assignment once. Share the walk for key and value operands. */
export function literalOperands(mod: PackedStorage, hashedString: number) {
  const { code } = mod;
  const signatures = indexPhysicalTypes(mod.types).entries;
  const definitions = (root: number) => {
    const parents = new Map<number, number | undefined>();
    const owner = new Map<number, number>();
    for (const list of code.innerFirst(root)) {
      const start = code.start(list);
      for (let row = start; row < code.end(list); row++) {
        if (code.is(row, "local.get")) owner.set(row, list);
        for (const child of code.nestedIn(row)) {
          const single = !parents.has(child) && (code.is(row, "if") || code.is(row, "block"));
          parents.set(child, single ? row : undefined);
          if (single) owner.set(row, list);
        }
      }
    }
    return (at: number) => {
      const local = code.word(at, 0);
      // A completed if preserves the incoming key only when both arms leave it alone.
      // Charge nested instructions to the same budget as the backwards walk.
      // Like operandPlace, allow 96 rows. A group of conditional property writes can exceed 64.
      let remaining = 96;
      const invalidates = (at: number) => !remaining-- || writtenLocal(code, at) === local;
      let row: number | undefined = at;
      while (row !== undefined && remaining > 0) {
        const list = owner.get(row);
        if (list === undefined) return;
        const start = code.start(list);
        while (row > start) {
          row--;
          if (!remaining--) return;
          if (writtenLocal(code, row) === local) return remaining && row > start ? row - 1 : undefined;
          const nested = code.nestedIn(row);
          if (nested.length && (!code.is(row, "if") || nested.some((arm) => code.some(arm, invalidates)))) return;
        }
        row = parents.get(list);
        remaining--; // The enclosing instruction also costs one row.
      }
    };
  };
  return ({ typeIdx, list }: PackedFunction) => {
    const { params } = signatures[typeIdx]!.definition as FuncTypeDef;
    let locals: ReturnType<typeof definitions> | undefined;
    const producer = (row: number): number | undefined => {
      if (!code.is(row, "local.get")) return row;
      if (code.word(row, 0) >= params.length) return (locals ??= definitions(list))(row);
    };
    const key = (row: number): number | undefined => {
      const source = producer(row);
      if (source === undefined || !code.is(source, "global.get")) return;
      const global = code.word(source, 0);
      if (literalPropertyKey(mod.globals[global] as GlobalDef<NeutralInstr>, hashedString)) return global;
    };
    return { key, producer };
  };
}

/**
 * The literal property key loaded by a row, directly or through a dominating local assignment. The same for instruction objects is `literalLocals` in `receiver-helper-sites.ts`.
 */
export function literalKeyRows(mod: PackedStorage, hashedString: number) {
  const operands = literalOperands(mod, hashedString);
  return (fn: PackedFunction) => operands(fn).key;
}

/** Only peel a self-contained, single-value suffix. A shared record.set
 * instruction can have different destinations in different instruction lists. */
export function descriptorCellOperand(ops: readonly NeutralInstr[], at: number) {
  let i = at - 1;
  if (ops[i]?.op === "integer.box") {
    i--;
    if (ops[i]?.op === "i32.add" && ops[i - 1]?.op === "i32.const") i -= 2;
    if (ops[i]?.op !== "local.get") return;
  } else if (ops[i]?.op !== "global.get" && ops[i]?.op !== "local.get") return;
  return i - 1;
}

/** The dense array's immutable lengthEntry always holds its own length
 * descriptor. Identify that exact load, never the incoming value or helper.
 * Both alias barriers still need the ordinary comparison to watched names. */
export function descriptorStoreKeyAt(
  mod: KeyModule,
  ops: readonly NeutralInstr[],
  at: number,
  slots: KeyLayout & { readonly arrays?: ArrayReadSlots },
) {
  const store = ops[at];
  if (store?.op !== "record.set" || store.type !== slots.propEntry || store.field !== PROP_ENTRY_FIELD.value) return;
  const arrays = slots.arrays;
  if (arrays) {
    const index = descriptorCellOperand(ops, at);
    const target = index === undefined ? undefined : ops[index];
    if (target?.op === "record.get" && target.type === arrays.type && target.field === arrays.lengthEntry)
      return "length";
  }
  return descriptorStoreKey(mod, store, slots);
}
