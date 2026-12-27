// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  globalGet,
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  localSlotTable,
  objectAs,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { proveHashedOwnAbsence } from "../../../runtime/wasmgc/values/hashed-own-absence.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  type Packed,
  type PackedFunction,
  packFunction,
  withChangedLists,
} from "../../../wasm/physical/packed-code.js";
import { rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { checkedMap, liveField } from "./literal-field-tests.js";
import { literalKeyRows, literalName } from "./literal-property-key.js";
import type { ArrayReadSlots } from "../resources/native-realm-arrays.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

type NeutralCall = Extract<NeutralInstr, { op: "call" }>;

/** The general Gets a read of a literal key can be: `fused` takes a mark where `get` takes the receiver again. */
interface GeneralReads {
  readonly get: number;
  readonly fused: number;
}

/**
 * Answers `array.push` and `array.pop` from Array.prototype, where the array has no property of that name, and (#9593)
 * `array.length` from the array. The names choose profitable sites only: no builtin identity or method value is assumed,
 * and the call stays at the original Get, before the arguments.
 */
export function specializeArrayReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  s: NativeReceiverSlots | undefined,
  general: GeneralReads,
): Packed<M> {
  if (!s?.arrays) return mod;
  const { arrays } = s;
  const { code } = mod;
  const calls = rowCallMatcher(mod, code);
  const literalKeys = literalKeyRows(mod, s.hashedString);
  const readers: PackedFunction[] = [];
  const known = new Map<string, number>();
  /** The reader of the literal key `key` in place of the general read `original`. */
  const readerOf = (original: number, key: number): number | undefined => {
    const name = literalName((mod.globals as GlobalDef<NeutralInstr>[])[key], s);
    const isMethod = (name === "push" || name === "pop") && arrays.prototype !== undefined;
    if (!isMethod && name !== "length") return;
    const kind = `${original}:${isMethod}`;
    let index = known.get(kind);
    if (index === undefined) {
      const miss = generalCall(original, isMethod ? get(1) : globalGet(key));
      const { typeIdx } = mod.functions[original]!;
      const reader = isMethod
        ? methodReader(s, arrays.prototype, typeIdx, miss)
        : lengthReader(s, arrays, typeIdx, miss);
      index = mod.functions.length + readers.length;
      readers.push(packFunction(code, reader));
      known.set(kind, index);
    }
    return index;
  };
  /** The key is a literal at the call where that is known, for the passes that look for one. */
  const generalCall = (original: number, key: NeutralInstr): NeutralInstr[] => [
    get(0),
    key,
    original === general.fused ? n(0) : get(0),
    { op: "call", funcIdx: original },
  ];
  /** The general read of the call in `row`, where only its key decides the answer beside the object. */
  const generalRead = (row: number, start: number): number | undefined => {
    if (row - 1 >= start && code.is(row - 1, "i32.const") && calls(row, general.fused)) return general.fused;
    if (row - 3 >= start && code.sameLocal(row - 3, row - 1) && calls(row, general.get)) return general.get;
    return;
  };
  const isSought = code.holding((row) => calls(row, general.fused) || calls(row, general.get));
  const functions = mod.functions.map((fn, index) => {
    if (index === general.get || index === general.fused || !isSought(fn.list)) return fn;
    const literalKey = literalKeys(fn);
    const list = withChangedLists(code, fn.list, isSought, (list, keep) => {
      const start = code.start(list);
      return code.rowsOf(list).map((row) => {
        const read = generalRead(row, start);
        const key = read === undefined || row - 2 < start ? undefined : literalKey(row - 2);
        const reader = read === undefined || key === undefined || forcesMiss() ? undefined : readerOf(read, key);
        return reader === undefined ? keep(row) : { ...(code.instruction(row) as NeutralCall), funcIdx: reader };
      });
    });
    return { ...fn, list };
  });
  return readers.length ? { ...mod, functions: [...functions, ...readers] } : mod;
}

const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };

/** The length of an array is a data property for good, and the array itself holds its entry. */
function lengthReader(
  { propEntry }: NativeReceiverSlots,
  { type, lengthEntry }: ArrayReadSlots,
  typeIdx: number,
  original: NeutralInstr[],
): WasmFunction<NeutralInstr> {
  return {
    name: "__read_array_length",
    typeIdx,
    exported: false,
    locals: [],
    body: [
      get(0),
      objectIs(type),
      ifEmpty([
        get(0),
        objectAs(type),
        recordGet(type, lengthEntry),
        recordGet(propEntry, PROP_ENTRY_FIELD.value),
        { op: "return" },
      ]),
      ...original,
    ],
  };
}

function methodReader(
  s: NativeReceiverSlots,
  parent: number,
  typeIdx: number,
  original: NeutralInstr[],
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
      ...original,
    ],
  };
}
