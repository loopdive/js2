// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get, i32Const as n, recordGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  createObjectPropertyEntryDeclaration,
  PROP_ENTRY_FIELD as field,
} from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  type CodeEntry,
  innerFirstLists,
  type Packed,
  type PackedCode,
  packFunction,
} from "../../../wasm/physical/packed-code.js";
import { closedScalarInterface } from "./closed-projection.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { keepsTypeIdentities, packedFunctionValues } from "./type-identities.js";

const mask = flags.accessor | flags.tombstone;
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const eq: ValType = { kind: "eqref" };
const i32: ValType = { kind: "i32" };
const literal = (op: NeutralInstr | undefined) => (op?.op === "i32.const" ? op.value : undefined);
/** Whether `row` casts to `type`, and traps for null. */
const castsTo = (code: PackedCode, row: number, type: number) =>
  code.is(row, "object.as", type) && !code.isMarked(row, "nullable");

// A prior hash load on this straight-line path proves its operand is a
// non-null struct. Only then can a key cast move before a flags rejection.
function knownKey(code: PackedCode, start: number, at: number, key: number, stringType: number): boolean {
  for (let row = at - 1; row >= start; row--) {
    if (code.nestedIn(row).length) return false;
    if (code.is(row, "local.tee", key) || code.is(row, "local.set", key))
      return row > start && castsTo(code, row - 1, stringType);
    if (row > start && code.is(row - 1, "local.get", key))
      if (castsTo(code, row, stringType) || code.is(row, "record.get", stringType)) return true;
  }
  return false;
}

/** The test of an entry's key or flags that begins at `at`, and leaves the block if the entry is another one. */
function descriptorGuard(code: PackedCode, at: number, end: number, entry: number) {
  const is = (row: number, op: NeutralInstr["op"], word?: number) => row < end && code.is(row, op, word);
  if (!is(at, "local.get")) return;
  let row = at + 1;
  if (is(row, "object.non_null")) row++;
  const read = row++;
  if (!is(read, "record.get", entry)) return;
  let key: number | undefined,
    cast = false;
  if (code.word(read, 1) === field.key) {
    if (!is(row, "local.get")) return;
    key = code.word(row++, 0);
    if (row < end && castsTo(code, row, COMPARABLE_OBJECT)) {
      row++;
      cast = true;
    }
    if (!is(row++, "object.same") || !is(row++, "i32.eqz")) return;
  } else if (code.word(read, 1) === field.flags) {
    if (!is(row++, "i32.const", mask) || !is(row++, "i32.and")) return;
    if (is(row, "i32.const", 0) && is(row + 1, "i32.ne")) row += 2;
  } else return;
  if (!is(row, "br_if")) return;
  return { key, cast, cell: code.word(at, 0), depth: code.word(row, 0), read, at, end: row + 1 };
}

/** Both tests of one entry, in either order, that begin at `at`: the one of the key is enough for a live key. */
function guardPair(code: PackedCode, start: number, at: number, end: number, entry: number, stringType: number) {
  const first = descriptorGuard(code, at, end, entry);
  const second = first && descriptorGuard(code, first.end, end, entry);
  if (!first || !second || first.cell !== second.cell || first.depth !== second.depth) return;
  if ((first.key === undefined) === (second.key === undefined)) return;
  const key = first.key === undefined ? second : first;
  if ((key === first && key.cast) || knownKey(code, start, at, key.key!, stringType)) return { key, end: second.end };
}

/** What becomes of a list whose allocations and flag writes go through the helpers, and whose guards ask for a live key. */
function changedList(code: PackedCode, list: number, entry: number, stringType: number, helpers: Helpers) {
  const [start, end] = [code.start(list), code.end(list)];
  const entries: CodeEntry[] = [];
  let hits = 0;
  let isChanged = false;
  for (let row = start; row < end; row++) {
    const makes = code.is(row, "record.new", entry);
    if (makes || (code.is(row, "record.set", entry) && code.word(row, 1) === field.flags)) {
      entries.push({ op: "call", funcIdx: makes ? helpers.create : helpers.change });
      isChanged = true;
      continue;
    }
    const pair = guardPair(code, start, row, end, entry, stringType);
    if (!pair) {
      entries.push(row);
      continue;
    }
    const { key } = pair;
    for (let at = key.at; at < key.end; at++) entries.push(at === key.read ? recordGet(entry, helpers.live) : at);
    row = pair.end - 1;
    hits++;
  }
  return hits || isChanged ? { list, entries, hits } : undefined;
}

/** The numbers of the functions that {@link fieldHelpers} makes, and of the field that they keep. */
interface Helpers {
  readonly create: number;
  readonly change: number;
  readonly live: number;
}

function fieldHelpers(entry: number, def: StructTypeDef, types: TypeDef[], typeIdx: number) {
  const live = def.fields.length;
  const keyFor = (flagsIndex: number, key: NeutralInstr[]): NeutralInstr[] => [
    get(flagsIndex),
    n(mask),
    { op: "i32.and" },
    { op: "if", blockType: { kind: "val", type: eq }, then: [nil], else: key },
  ];

  types.push(
    { kind: "func", params: def.fields.map((f) => f.type), results: [{ kind: "ref", typeIdx: entry }] },
    { kind: "func", params: [{ kind: "ref_null", typeIdx: entry }, i32], results: [] },
  );
  const create: WasmFunction<NeutralInstr> = {
    name: "__create_data_entry",
    exported: false,
    locals: [],
    typeIdx,
    body: [
      ...def.fields.map((_, i) => get(i)),
      ...keyFor(field.flags, [get(field.key)]),
      { op: "record.new", type: entry },
    ],
  };
  const change: WasmFunction<NeutralInstr> = {
    name: "__set_entry_flags",
    exported: false,
    locals: [],
    typeIdx: typeIdx + 1,
    body: [
      get(0),
      get(1),
      { op: "record.set", type: entry, field: field.flags },
      get(0),
      ...keyFor(1, [get(0), recordGet(entry, field.key)]),
      { op: "record.set", type: entry, field: live },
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
export function liveDataKeys<M extends PhysicalModuleStorage<NeutralInstr>>(
  m: Packed<M>,
  entry: number,
  stringType: number,
): Packed<M> {
  const boundary = closedScalarInterface(m);
  if (!boundary) return m;
  const { publicTypes: exposed, flat } = boundary;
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
  const makesEntry = (ops: readonly NeutralInstr[]) => ops.some((op) => op.op === "record.new" && op.type === entry);
  let unsafe = m.elements.some((element) => makesEntry(element.offset));
  const { code } = m;
  const helpers = { create: m.functions.length, change: m.functions.length + 1, live };
  const changed = [...innerFirstLists(m)].flatMap((list) => changedList(code, list, entry, stringType, helpers) ?? []);
  if (!changed.some(({ hits }) => hits)) return m;
  const globals = m.globals.map((g) => {
    const a = g.init;
    const nullRef = (x: NeutralInstr | undefined) =>
      x?.op === "object.null" && [COMPARABLE_OBJECT, ANY_OBJECT].includes(x.type ?? ANY_OBJECT);
    if (!makesEntry(a)) return g;
    const end = a.at(-1);
    if (
      a.length !== 7 ||
      end?.op !== "record.new" ||
      end.type !== entry ||
      literal(a[2]) !== mask ||
      a[0]?.op !== "object.null" ||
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
    !keepsTypeIdentities(m, packedFunctionValues(m), types, exposed)
  )
    return m;

  for (const { list, entries } of changed) code.rewrite(list, entries);
  const added = fieldHelpers(entry, def, types, flat.length).map((fn) => packFunction(code, fn));
  return { ...m, types, globals, functions: [...m.functions, ...added] };
}
