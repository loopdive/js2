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
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { checkedMap, liveField } from "./literal-field-tests.js";
import { packedArrayGuard } from "./packed-array-storage.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { literalCodeUnits } from "./receiver-written-values.js";

// The names choose profitable sites only. No builtin identity or method
// value is assumed. The call stays at the original Get, before arguments.
export function specializeArrayMethodReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  s: NativeReceiverSlots | undefined,
  fused: number,
  getter: number,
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
  // Reserve only the signatures actually used. The direct Get's third
  // argument is the JS receiver. The fused read's third argument is a site id.
  const helpers = new Map<number, number>();
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();

  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    for (const [i, op] of ops.entries()) {
      const key = ops[i - 2];
      const last = ops[i - 1];
      if (op.op === "call" && key?.op === "global.get" && selected(key.index)) {
        const original =
          last?.op === "i32.const" && match(op, fused)
            ? fused
            : packed !== undefined && last?.op === "local.get" && match(op, getter)
              ? getter
              : undefined;
        if (original !== undefined) {
          if (!helpers.has(original)) helpers.set(original, mod.functions.length + helpers.size);
          out.push({ ...op, funcIdx: helpers.get(original)! });
          continue;
        }
      }
      out.push(rewriteChildren(op, rewrite));
    }
    return out;
  }
  const functions = mod.functions.map((fn) => {
    let contains = false;
    walkInstructionDag(fn.body, (op) => {
      if (match(op, fused) || (packed !== undefined && match(op, getter))) contains = true;
    });
    return contains ? { ...fn, body: rewrite(fn.body) } : fn;
  });
  if (!helpers.size) return mod;
  for (const original of helpers.keys()) {
    functions.push(methodReader(s, parent, packed, original, mod.functions[original]!.typeIdx, original === getter));
  }
  return { ...mod, functions };
}

const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };

function methodReader(
  s: NativeReceiverSlots,
  parent: number,
  packed: number | undefined,
  original: number,
  typeIdx: number,
  direct: boolean,
): WasmFunction<NeutralInstr> {
  const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
  const { at, locals } = localSlotTable(3, {
    map: { name: "properties", type: nullable(s.propMap) },
    cell: { name: "descriptor", type: nullable(s.propEntry) },
    parent: { name: "prototype", type: nullable(s.object) },
  });
  // Only immutable hashed string literals reach this helper. The plain
  // Get ABI erases the key's static type, so recover it once for the probes.
  const key = direct ? 3 + locals.length : 1;
  if (direct) locals.push({ name: "methodKey", type: nullable(s.hashedString) });
  const field = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: s.object, field: fieldIdx });
  const object: NeutralInstr[] = [get(0), { op: "object.as", type: s.object }];
  const chain: NeutralInstr[] = [
    ...object,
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
  ];
  const result: NeutralInstr[] = [
    get(at.parent),
    field(OBJECT_FIELD.props),
    tee(at.map),
    { op: "object.is_null" },
    miss,
    ...liveField(s, at, key),
    { op: "return" },
  ];
  // The only own keys before escape are length and numeric indices. Each
  // selected method still requires the live prototype and a data descriptor.
  const packedMethod: NeutralInstr[] =
    packed === undefined
      ? []
      : [
          {
            op: "block",
            blockType: { kind: "empty" },
            body: [
              ...packedArrayGuard(s, packed),
              ...chain,
              // A stale slot hint is not a reason to give up packed storage.
              // We proved the array has no own method. Probe the actual prototype
              // and let the original Get handle accessors and inherited cases.
              { op: "block", blockType: { kind: "empty" }, body: result },
              get(at.parent),
              { op: "object.non_null" },
              get(key),
              { op: "call", funcIdx: s.findOwn },
              tee(at.cell),
              { op: "object.is_null" },
              miss,
              ...maskOwnDataEntryFlags(s.propEntry, at.cell),
              miss,
              get(at.cell),
              { op: "record.get", type: s.propEntry, field: PROP_ENTRY_FIELD.value },
              { op: "return" },
            ],
          },
        ];
  const ordinary = direct ? [] : [ordinaryMethod(s, locals, at, chain, result)];
  const restoreKey: NeutralInstr[] = direct ? [get(1), { op: "object.as", type: s.hashedString }, set(key)] : [];
  return {
    name: direct ? "__packed_method_get" : "__read_array_method",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...restoreKey,
      ...packedMethod,
      ...ordinary,
      // A miss must retain the actual receiver for inherited getters.
      get(0),
      get(1),
      get(2),
      { op: "call", funcIdx: original },
    ],
  };
}

function ordinaryMethod(
  s: NativeReceiverSlots,
  locals: LocalDef[],
  shared: { map: number; cell: number },
  chain: NeutralInstr[],
  result: NeutralInstr[],
): NeutralInstr {
  const i32 = { kind: "i32" } as const;
  const probes = localSlotTable(3 + locals.length, {
    hash: { name: "keyHash", type: i32 },
    occupiedKey: { name: "occupiedKey", type: { kind: "eqref" } },
    occupiedHash: { name: "occupiedHash", type: i32 },
    probe: { name: "probe", type: i32 },
  });
  locals.push(...probes.locals);
  const at = { ...shared, ...probes.at };
  return {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      ...checkedMap(s, 0, at.map),
      get(0),
      { op: "object.as", type: s.object },
      { op: "record.get", type: s.object, field: OBJECT_FIELD.flags },
      n(flags.arrayExotic),
      { op: "i32.and" },
      eqz,
      miss,
      ...chain,
      // Never use a slot hint as absence evidence. The bounded probe
      // starts at the real hash, and bails on every uncertain collision.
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
      ...result,
    ],
  };
}
