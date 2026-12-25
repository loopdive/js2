// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
  localSlotTable,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { proveHashedOwnAbsence } from "../../../runtime/wasmgc/values/hashed-own-absence.js";
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { checkedMap, liveField } from "./literal-field-tests.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { literalCodeUnits } from "./receiver-written-values.js";

/**
 * Answers `array.push` and `array.pop` from Array.prototype, where the array has no property of that name. The names
 * choose profitable sites only: no builtin identity or method value is assumed, and the call stays at the original Get,
 * before the arguments.
 */
export function specializeArrayMethodReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  s: NativeReceiverSlots | undefined,
  fused: number,
): M {
  const parent = s?.arrayPrototype;
  if (!s || parent === undefined) return mod;
  const keys = new Map<number, boolean>();
  const selected = (key: number) => {
    let named = keys.get(key);
    if (named === undefined) {
      const chars = literalCodeUnits(mod, key, s.hashedString);
      const name = chars && chars.length <= 4 && String.fromCharCode(...chars);
      named = name === "push" || name === "pop";
      keys.set(key, named);
    }
    return named;
  };
  const isRead = directCallMatcher(mod);
  const helper = mod.functions.length;
  let changed = false;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    for (const [i, op] of ops.entries()) {
      const key = ops[i - 2];
      // The third argument of a fused read is a constant.
      if (
        key?.op === "global.get" &&
        ops[i - 1]?.op === "i32.const" &&
        isRead(op, fused) &&
        selected(key.index) &&
        !forcesMiss()
      ) {
        changed = true;
        out.push({ ...op, funcIdx: helper });
      } else out.push(rewriteChildren(op, rewrite));
    }
    return out;
  }
  const functions = mod.functions.map((fn) => {
    let reads = false;
    walkInstructionDag(fn.body, (op) => {
      if (isRead(op, fused)) reads = true;
    });
    return reads ? { ...fn, body: rewrite(fn.body) } : fn;
  });
  if (!changed) return mod;
  return { ...mod, functions: [...functions, methodReader(s, parent, fused, mod.functions[fused]!.typeIdx)] };
}

const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };

function methodReader(
  s: NativeReceiverSlots,
  parent: number,
  original: number,
  typeIdx: number,
): WasmFunction<NeutralInstr> {
  const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
  const i32 = { kind: "i32" } as const;
  const { at, locals } = localSlotTable(3, {
    map: { name: "properties", type: nullable(s.propMap) },
    cell: { name: "descriptor", type: nullable(s.propEntry) },
    parent: { name: "prototype", type: nullable(s.object) },
    hash: { name: "keyHash", type: i32 },
    occupiedKey: { name: "occupiedKey", type: { kind: "eqref" } },
    occupiedHash: { name: "occupiedHash", type: i32 },
    probe: { name: "probe", type: i32 },
  });
  const field = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: s.object, field: fieldIdx });
  const array: NeutralInstr[] = [get(0), { op: "object.as", type: s.object }];
  return {
    name: "__read_array_method",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...checkedMap(s, 0, at.map),
          ...array,
          field(OBJECT_FIELD.flags),
          n(flags.arrayExotic),
          { op: "i32.and" },
          eqz,
          miss,
          ...array,
          field(OBJECT_FIELD.proto),
          tee(at.parent),
          { op: "object.is_null" },
          miss,
          get(at.parent),
          { op: "global.get", index: parent },
          { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
          { op: "object.same" },
          eqz,
          miss,
          get(at.parent),
          field(OBJECT_FIELD.flags),
          n(BUILTIN_IDENTITY_ONLY_FLAG),
          { op: "i32.and" },
          miss,
          // Never use a slot hint as absence evidence. The bounded probe starts at the real hash, and bails on every
          // uncertain collision. An array's elements may lie outside its table, but they have no such key.
          get(1),
          { op: "object.as", type: s.hashedString },
          { op: "record.get", type: s.hashedString, field: HASHED_STRING_HASH_FIELD },
          tee(at.hash),
          eqz,
          miss,
          get(at.hash),
          set(at.probe),
          proveHashedOwnAbsence(
            { entryTypeIdx: s.propEntry, mapTypeIdx: s.propMap, hashedStringType: s.hashedString },
            { ...at, entry: at.cell },
            2,
          ),
          get(at.parent),
          field(OBJECT_FIELD.props),
          tee(at.map),
          { op: "object.is_null" },
          miss,
          ...liveField(s, at, 1),
          { op: "return" },
        ],
      },
      // A miss must retain the actual receiver for inherited getters.
      get(0),
      get(1),
      get(2),
      { op: "call", funcIdx: original },
    ],
  };
}
