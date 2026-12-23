// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get, i32Const as n } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  createObjectPropertyEntryDeclaration,
  PROP_ENTRY_FIELD as field,
} from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { EQ_HEAP_TYPE } from "../../../runtime/wasmgc/values/prototype-receiver-bodies.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { StructTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { closedScalarInterface, projectionRewriter } from "./closed-projection.js";
import { canonicalTypes, preservesProjectedTypeIdentities } from "./canonical-gc-types.js";

const mask = flags.accessor | flags.tombstone;
const nil: Instr = { op: "ref.null.eq" };
const eq: ValType = { kind: "eqref" };
const i32: ValType = { kind: "i32" };
const local = (op: Instr | undefined) => (op?.op === "local.get" ? op.index : undefined);
const literal = (op: Instr | undefined) => (op?.op === "i32.const" ? op.value : undefined);
const load = (entry: number, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx: entry, fieldIdx });

// A prior hash load on this straight-line path proves its operand is a
// non-null struct. Only then can a key cast move before a flags rejection.
function knownKey(ops: Instr[], at: number, key: number, stringType: number) {
  for (let i = at - 1; i >= 0; i--) {
    const op = ops[i]!;
    if (op.op === "if" || op.op === "loop" || op.op === "block" || op.op === "try" || op.op === "try_table")
      return false;
    if ((op.op === "local.tee" || op.op === "local.set") && op.index === key) {
      const def = ops[i - 1];
      return def?.op === "ref.cast" && def.typeIdx === stringType;
    }
    if (op.op === "ref.cast" && op.typeIdx === stringType && local(ops[i - 1]) === key) return true;
    if (op.op === "struct.get" && op.typeIdx === stringType && local(ops[i - 1]) === key) return true;
  }
  return false;
}
function descriptorGuard(ops: Instr[], at: number, entry: number) {
  const cell = local(ops[at]);
  if (cell === undefined) return;
  let p = at + 1;
  if (ops[p]?.op === "ref.as_non_null") p++;
  const read = ops[p++];
  if (read?.op !== "struct.get" || read.typeIdx !== entry) return;
  let key: number | undefined,
    cast = false;
  if (read.fieldIdx === field.key) {
    key = local(ops[p++]);
    if (key === undefined) return;
    const c = ops[p];
    if (c?.op === "ref.cast" && c.typeIdx === EQ_HEAP_TYPE) {
      p++;
      cast = true;
    }
    if (ops[p++]?.op !== "ref.eq" || ops[p++]?.op !== "i32.eqz") return;
  } else if (read.fieldIdx === field.flags) {
    if (literal(ops[p++]) !== mask || ops[p++]?.op !== "i32.and") return;
    if (literal(ops[p]) === 0 && ops[p + 1]?.op === "i32.ne") p += 2;
  } else return;
  const branch = ops[p++];
  if (branch?.op === "br_if") return { key, cast, cell, depth: branch.depth, read, at, end: p };
}

function guardPair(ops: Instr[], at: number, entry: number, stringType: number) {
  const first = descriptorGuard(ops, at, entry);
  const second = first && descriptorGuard(ops, first.end, entry);
  if (!first || !second || first.cell !== second.cell || first.depth !== second.depth) return;
  if ((first.key === undefined) === (second.key === undefined)) return;
  const key = first.key === undefined ? second : first;
  if ((key === first && key.cast) || knownKey(ops, at, key.key!, stringType)) return { key, end: second.end };
}

function fieldHelpers(entry: number, def: StructTypeDef, types: TypeDef[], typeIdx: number) {
  const live = def.fields.length;
  const keyFor = (flagsIndex: number, key: Instr[]): Instr[] => [
    get(flagsIndex),
    n(mask),
    { op: "i32.and" },
    { op: "if", blockType: { kind: "val", type: eq }, then: [nil], else: key },
  ];

  types.push(
    { kind: "func", params: def.fields.map((f) => f.type), results: [{ kind: "ref", typeIdx: entry }] },
    { kind: "func", params: [{ kind: "ref_null", typeIdx: entry }, i32], results: [] },
  );
  const create: WasmFunction = {
    name: "__create_data_entry",
    exported: false,
    locals: [],
    typeIdx,
    body: [
      ...def.fields.map((_, i) => get(i)),
      ...keyFor(field.flags, [get(field.key)]),
      { op: "struct.new", typeIdx: entry },
    ],
  };
  const change: WasmFunction = {
    name: "__set_entry_flags",
    exported: false,
    locals: [],
    typeIdx: typeIdx + 1,
    body: [
      get(0),
      get(1),
      { op: "struct.set", typeIdx: entry, fieldIdx: field.flags },
      get(0),
      ...keyFor(1, [get(0), load(entry, field.key)]),
      { op: "struct.set", typeIdx: entry, fieldIdx: live },
    ],
  };
  return [create, change];
}

/** A descriptor's original key stays available for ordinary lookup, including
 * accessors. Maintain a second identity for the hot own-data case only. The
 * two fields differ only when an entry is deleted or becomes an accessor.
 * A null query must never be allowed to match an invalidated identity.
 * Runs after internalGcCarriers has rejected indexed abstract heap types.
 * Refuse open modules and structural aliases before publishing any change. */
export function liveDataKeys<M extends PhysicalModuleStorage>(m: M, entry: number, stringType: number): M {
  const boundary = closedScalarInterface(m);
  if (!boundary) return m;
  const { publicTypes: exposed, functionType: signature, flat } = boundary;
  const def = flat[entry]?.definition;
  const expected = createObjectPropertyEntryDeclaration();
  if (
    expected.kind !== "struct" ||
    flat[stringType]?.definition.kind !== "struct" ||
    !def ||
    def.kind !== "struct" ||
    def.superTypeIdx !== undefined ||
    flat[entry]!.memberIndex !== undefined ||
    def.fields.length !== expected.fields.length ||
    def.fields.some(
      (f, i) => f.type.kind !== expected.fields[i]!.type.kind || f.mutable !== expected.fields[i]!.mutable,
    )
  )
    return m;
  const live = def.fields.length;
  const types: TypeDef[] = [...m.types];
  types[flat[entry]!.recordIndex] = { ...def, fields: [...def.fields, { name: "liveKey", type: eq, mutable: true }] };
  const addressTaken = new Set<number>();
  for (const { funcIndices } of m.elements) for (const idx of funcIndices) addressTaken.add(signature(idx));
  const make = m.functions.length,
    update = make + 1;
  let hits = 0;
  let unsafe = false;
  for (const element of m.elements)
    walkInstructionDag(element.offset, (op) => {
      if (op.op === "struct.new" && op.typeIdx === entry) unsafe = true;
      if (op.op === "ref.func") addressTaken.add(signature(op.funcIdx));
    });
  const rewrite = projectionRewriter((a, child) => {
    const out: Instr[] = [];
    for (let i = 0; i < a.length; i++) {
      const op = a[i]!;
      if (op.op === "ref.func") addressTaken.add(signature(op.funcIdx));
      if (op.op === "struct.new" && op.typeIdx === entry) {
        out.push({ op: "call", funcIdx: make });
        continue;
      }
      if (op.op === "struct.set" && op.typeIdx === entry && op.fieldIdx === field.flags) {
        out.push({ op: "call", funcIdx: update });
        continue;
      }
      const match = op.op === "local.get" && guardPair(a, i, entry, stringType);
      if (match) {
        const { key, end } = match;
        for (const x of a.slice(key.at, key.end)) out.push(x === key.read ? load(entry, live) : x);
        i = end - 1;
        hits++;
        continue;
      }
      out.push(rewriteChildren(op, child));
    }
    return out;
  });
  const functions = m.functions.map((f) => ({ ...f, body: rewrite(f.body) }));
  if (!hits) return m;
  const globals = m.globals.map((g) => {
    const a = g.init;
    const nullRef = (x: Instr | undefined) =>
      x?.op === "ref.null.eq" || (x?.op === "ref.null" && x.typeIdx === flags.noneHeap);
    let creates = false;
    walkInstructionDag(a, (op) => {
      if (op.op === "struct.new" && op.typeIdx === entry) creates = true;
      if (op.op === "ref.func") addressTaken.add(signature(op.funcIdx));
    });
    if (!creates) return g;
    const end = a.at(-1);
    if (
      a.length !== 7 ||
      end?.op !== "struct.new" ||
      end.typeIdx !== entry ||
      literal(a[2]) !== mask ||
      a[0]?.op !== "ref.null.eq" ||
      !nullRef(a[1]) ||
      literal(a[3]) !== 0 ||
      !nullRef(a[4]) ||
      !nullRef(a[5])
    ) {
      unsafe = true;
      return g;
    }
    return { ...g, init: [...a.slice(0, -1), nil, end] };
  });
  const ids = canonicalTypes(m.types, new Map(), { id: 0 });
  if (
    unsafe ||
    ids.indexOf(ids[entry]!) !== ids.lastIndexOf(ids[entry]!) ||
    !preservesProjectedTypeIdentities(m.types, types, exposed, addressTaken)
  )
    return m;

  const helpers = fieldHelpers(entry, def, types, flat.length);
  return { ...m, types, globals, functions: [...functions, ...helpers] };
}
