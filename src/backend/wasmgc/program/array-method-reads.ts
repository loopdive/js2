// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
  localSlotTable,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { proveHashedOwnAbsence } from "../../../runtime/wasmgc/values/hashed-own-absence.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { EQ_HEAP_TYPE } from "../../../runtime/wasmgc/values/prototype-receiver-bodies.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { checkedMap, liveField } from "./literal-field-tests.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { literalCodeUnits } from "./receiver-written-values.js";

// The names choose profitable sites only. No builtin identity or method
// value is assumed. The call stays at the original Get, before arguments.
export function specializeArrayMethodReads<M extends PhysicalModuleStorage>(
  mod: M,
  s: NativeReceiverSlots | undefined,
  fused: number,
  packed?: number,
): M {
  const parent = s?.arrayPush?.arrayPrototype;
  if (!s || parent === undefined || !mod.globals[parent]) return mod;
  const keys = new Map<number, boolean>();
  function selected(key: number) {
    if (!keys.has(key)) {
      const chars = literalCodeUnits(mod, key, s!.hashedString);
      const name = chars && chars.length <= 4 && String.fromCharCode(...chars);
      keys.set(key, name === "push" || name === "pop");
    }
    return keys.get(key);
  }
  const match = directCallMatcher(mod);
  const target = mod.functions.length;
  const memo = new WeakMap<Instr[], Instr[]>();
  let used = false;
  function rewrite(ops: Instr[]): Instr[] {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out: Instr[] = [];
    memo.set(ops, out);
    for (const [i, op] of ops.entries()) {
      const key = ops[i - 2];
      if (
        op.op === "call" &&
        match(op, fused) &&
        ops[i - 1]?.op === "i32.const" &&
        key?.op === "global.get" &&
        selected(key.index)
      ) {
        out.push({ ...op, funcIdx: target });
        used = true;
      } else out.push(rewriteChildren(op, rewrite));
    }
    return out;
  }
  const functions = mod.functions.map((fn) => {
    let contains = false;
    walkInstructionDag(fn.body, (op) => {
      if (match(op, fused)) contains = true;
    });
    return contains ? { ...fn, body: rewrite(fn.body) } : fn;
  });
  if (!used) return mod;
  const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
  const i32 = { kind: "i32" } as const;
  const { at, locals } = localSlotTable(3, {
    map: { name: "properties", type: nullable(s.propMap) },
    cell: { name: "descriptor", type: nullable(s.propEntry) },
    hash: { name: "keyHash", type: i32 },
    occupiedKey: { name: "occupiedKey", type: { kind: "eqref" } },
    occupiedHash: { name: "occupiedHash", type: i32 },
    probe: { name: "probe", type: i32 },
    parent: { name: "prototype", type: nullable(s.object) },
  });
  const miss: Instr = { op: "br_if", depth: 0 };
  const eqz: Instr = { op: "i32.eqz" };
  const field = (fieldIdx: number): Instr => ({ op: "struct.get", typeIdx: s.object, fieldIdx });
  const object: Instr[] = [get(0), { op: "ref.cast", typeIdx: s.object }];
  const chain: Instr[] = [
    ...object,
    field(OBJECT_FIELD.proto),
    tee(at.parent),
    { op: "ref.is_null" },
    miss,
    get(at.parent),
    { op: "global.get", index: parent },
    { op: "ref.cast_null", typeIdx: EQ_HEAP_TYPE },
    { op: "ref.eq" },
    eqz,
    miss,
    get(at.parent),
    field(OBJECT_FIELD.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
    miss,
  ];
  const result: Instr[] = [
    get(at.parent),
    field(OBJECT_FIELD.props),
    tee(at.map),
    { op: "ref.is_null" },
    miss,
    ...liveField(s, at, 1),
    { op: "return" },
  ];
  // The only own keys before escape are length and numeric indices. Each
  // selected method still requires the live prototype and a data descriptor.
  const packedMethod: Instr[] =
    packed === undefined
      ? []
      : [
          {
            op: "block",
            blockType: { kind: "empty" },
            body: [
              get(0),
              { op: "ref.test", typeIdx: packed },
              eqz,
              miss,
              { op: "global.get", index: s.state },
              n(BUILTIN_REALM_INITIALIZED),
              { op: "i32.ne" },
              miss,
              ...object,
              field(OBJECT_FIELD.props),
              { op: "ref.is_null" },
              eqz,
              miss,
              ...object,
              field(OBJECT_FIELD.flags),
              n(flags.arrayExotic),
              { op: "i32.ne" },
              miss,
              ...chain,
              // A stale slot hint is not a reason to give up packed storage.
              // We proved the array has no own method. Probe the actual prototype
              // and let the original Get handle accessors and inherited cases.
              { op: "block", blockType: { kind: "empty" }, body: result },
              get(at.parent),
              { op: "ref.as_non_null" },
              get(1),
              { op: "call", funcIdx: s.findOwn },
              tee(at.cell),
              { op: "ref.is_null" },
              miss,
              ...maskOwnDataEntryFlags(s.propEntry, at.cell),
              miss,
              get(at.cell),
              { op: "struct.get", typeIdx: s.propEntry, fieldIdx: PROP_ENTRY_FIELD.value },
              { op: "return" },
            ],
          },
        ];
  functions.push({
    name: "__read_array_method",
    typeIdx: mod.functions[fused]!.typeIdx,
    exported: false,
    locals,
    body: [
      ...packedMethod,
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...checkedMap(s, 0, at.map),
          ...object,
          field(OBJECT_FIELD.flags),
          n(flags.arrayExotic),
          { op: "i32.and" },
          eqz,
          miss,
          ...chain,
          // Never use a slot hint as absence evidence. The bounded probe
          // starts at the real hash, and bails on every uncertain collision.
          get(1),
          { op: "ref.cast", typeIdx: s.hashedString },
          { op: "struct.get", typeIdx: s.hashedString, fieldIdx: HASHED_STRING_HASH_FIELD },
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
          ...result,
        ],
      },
      get(0),
      get(1),
      get(2),
      { op: "call", funcIdx: fused },
    ],
  });
  return { ...mod, functions };
}
