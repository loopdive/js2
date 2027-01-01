// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { arrayMethodNames } from "./realm-feature-groups.js";
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  globalGet,
  i32Const as n,
  ifEmpty,
  localGet as get,
  nullableRef,
  objectNull,
  recordSet,
  localTee as tee,
  localSlotTable,
  objectAs,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, OBJECT_FIELD_COUNT, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { codeRows, rowsOf, seek } from "../../../wasm/physical/code-columns.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { specializeEmptyArrays } from "./empty-array-creation.js";
import { sameLocal } from "./operand-start.js";
import type { TypeDef, GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  type Packed,
  type PackedFunction,
  packFunction,
  withChangedLists,
} from "../../../wasm/physical/packed-code.js";
import { rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { liveField } from "./literal-field-tests.js";
import { literalKeyRows, literalName } from "./literal-property-key.js";
import type { ArrayReadSlots } from "../resources/native-realm-arrays.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

type NeutralCall = Extract<NeutralInstr, { op: "call" }>;

/** The general Gets a read of a literal key can be: `fused` takes a mark where `get` takes the receiver again. */
interface GeneralReads {
  readonly get: number;
  readonly fused?: number;
}

const RECORD_ALLOCATIONS = seek(["record.new"]);
const FIXED_SEQUENCES = seek(["sequence.new_fixed"]);

/** Match the initialized elements, size, immutable length cell, filling and
 * filling range of the sole dense allocation in this factory. */
function denseInitialization(
  body: NeutralInstr[],
  { type, dense }: Pick<NonNullable<NativeReceiverSlots["arrays"]>, "type" | "dense">,
) {
  const index = body.findIndex((op) => op.op === "record.new" && op.type === type);
  if (index < 7) return;
  let arrays = 0;
  for (const row of rowsOf(body, RECORD_ALLOCATIONS)) if (codeRows().operand[row] === type) arrays++;
  if (arrays !== 1) return;
  const [storage, size, entry, present, filling, first, count] = body.slice(index - 7, index);
  const elements = dense.elementsTypeIdx;
  if (
    storage?.op !== "if" ||
    storage.blockType.kind !== "val" ||
    storage.blockType.type.kind !== "ref_null" ||
    storage.blockType.type.typeIdx !== elements ||
    storage.then.length !== 5 ||
    storage.else?.length !== 1 ||
    storage.else[0]?.op !== "object.null" ||
    storage.else[0].type !== elements ||
    size?.op !== "i32.const" ||
    size.value !== 0 ||
    entry?.op !== "local.get" ||
    present?.op !== "object.non_null" ||
    filling?.op !== "object.null" ||
    filling.type !== elements ||
    first?.op !== "i32.const" ||
    first.value !== 0 ||
    count?.op !== "i32.const" ||
    count.value !== 0
  )
    return;
  const [length, cap, min, truncate, allocation] = storage.then;
  if (
    length?.op !== "local.get" ||
    cap?.op !== "f64.const" ||
    !(cap.value >= 0) ||
    min?.op !== "f64.min" ||
    truncate?.op !== "i32.trunc_f64_u" ||
    allocation?.op !== "sequence.new_default" ||
    allocation.type !== elements
  )
    return;
  return { index, storage, length, elements, entry, start: index - 10 };
}

/** Only ArrayCreate's private elements sequence can share this empty
 * storage. Its length is immutable and zero, so a first append must grow
 * the sequence before storing. The array, table and length cell stay fresh.
 * The argument vector uses the same sequence type but has a different ABI. */
export function shareEmptyElements<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  arrays: NativeReceiverSlots["arrays"],
): M {
  if (!arrays) return mod;
  const { create, type, dense, boxNumber } = arrays;
  if (create === undefined || mod.imports.length || type !== dense.arrayTypeIdx) return mod;
  const fn = mod.functions[create];
  if (!fn) return mod;
  const { body } = fn;
  const init = denseInitialization(body, { type, dense });
  if (!init) return mod;
  const { index, storage, length, elements } = init;
  const copy = body.slice();
  copy[index - 7] = {
    ...storage,
    then: [
      length,
      { op: "f64.const", value: 0 },
      { op: "f64.eq" },
      { op: "if", blockType: storage.blockType, then: [globalGet(mod.globals.length)], else: storage.then },
    ],
  };
  const functions = mod.functions.slice();
  functions[create] = { ...fn, body: copy };
  const globals = mod.globals.slice();
  globals.push({
    name: "emptyDenseElements",
    type: { kind: "ref", typeIdx: elements },
    mutable: false,
    init: [{ op: "sequence.new_fixed", type: elements, length: 0 }],
  });
  const shared = { ...mod, functions, globals };
  return length.index === 0 ? specializeEmptyArrays(shared, create, boxNumber, init.start, mod.globals.length) : shared;
}

/**
 * Answers named methods from Array.prototype where the array has no property of that name, and (#9593)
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
  const calls = rowCallMatcher(mod);
  const literalKeys = literalKeyRows(mod, s.hashedString);
  const readers: PackedFunction[] = [];
  const known = new Map<string, number>();
  /** The reader of the literal key `key` in place of the general read `original`. */
  const readerOf = (original: number, key: number): number | undefined => {
    const name = literalName((mod.globals as GlobalDef<NeutralInstr>[])[key], s);
    const isMethod = name !== undefined && arrayMethodNames.has(name) && arrays.prototype !== undefined;
    if (!isMethod && name !== "length") return;
    const kind = `${original}:${isMethod}`;
    let index = known.get(kind);
    if (index === undefined) {
      const miss = generalCall(original, isMethod ? get(1) : globalGet(key));
      const { typeIdx } = mod.functions[original]!;
      const reader = isMethod
        ? methodReader(s, arrays.type, arrays.prototype, typeIdx, miss)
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
  arrayType: number,
  parent: number,
  typeIdx: number,
  original: NeutralInstr[],
): WasmFunction<NeutralInstr> {
  const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });

  const { at, locals } = localSlotTable(3, {
    map: { name: "properties", type: nullable(s.propMap) },
    cell: { name: "descriptor", type: nullable(s.propEntry) },
    parent: { name: "prototype", type: nullable(s.object) },
  });
  const field = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: s.object, field: fieldIdx });
  const array: NeutralInstr[] = [get(0), objectAs(arrayType)];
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
          get(0),
          objectIs(arrayType),
          eqz,
          miss,
          globalGet(s.state),
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          // A dense array always owns the non-configurable length entry.
          // If this is the only table entry, no own name can shadow a catalog method.
          // Dense elements outside the table have only numeric keys.
          ...array,
          field(OBJECT_FIELD.count),
          n(1),
          { op: "i32.ne" },
          miss,
          ...array,
          field(OBJECT_FIELD.flags),
          n(flags.arrayExotic | BUILTIN_IDENTITY_ONLY_FLAG),
          { op: "i32.and" },
          n(flags.arrayExotic),
          { op: "i32.ne" },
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

/** Called only with the closed module's table-read barrier. Delay the factory's
 * fresh table, never the length descriptor. All dense operations keep updating
 * that very descriptor; the first ordinary lookup publishes it in its original
 * slot. Construction and publication cannot call out or expose a partial table. */
export function deferArrayTable(
  s: NativeReceiverSlots,
  types: TypeDef[],
  functions: WasmFunction<NeutralInstr>[],
): number | undefined {
  const a = s.arrays;
  if (!a || a.create === undefined || a.type !== a.dense.arrayTypeIdx) return;
  const fn = functions[a.create];
  if (!fn) return;
  const { body } = fn;
  const init = denseInitialization(body, a);
  if (!init || a.lengthEntry !== a.dense.firstSlot + 2 || a.dense.firstSlot < OBJECT_FIELD_COUNT) return;
  const { start, entry, length } = init;
  // Work backwards from record.new. Every intervening operand must
  // produce exactly one field, without consuming the proposed table.
  const [requested, limit, compare] = body.slice(start, start + 3);
  const optional = a.dense.firstSlot - OBJECT_FIELD_COUNT;
  const make = start - optional - 5;
  const table = body[make];
  if (
    make < 2 ||
    table?.op !== "sequence.new_fixed" ||
    table.type !== s.propMap ||
    table.length !== 2 ||
    !sameLocal(requested, length) ||
    limit?.op !== "f64.const" ||
    compare?.op !== "f64.le" ||
    !body.slice(make + 5, start).every((op) => op.op === "object.null")
  )
    return;
  const header = [1, 0, flags.arrayExotic, 1];
  if (
    !header.every((value, i) => {
      const op = body[make + 1 + i];
      return op?.op === "i32.const" && op.value === value;
    })
  )
    return;
  const slots = body.slice(make - 2, make);
  if (
    !slots.some((op) => op.op === "object.null" && op.type === s.propEntry) ||
    !slots.some((op) => op.op === "local.get" && op.index === entry.index)
  )
    return;
  let tables = 0;
  for (const row of rowsOf(body, FIXED_SEQUENCES)) if (codeRows().operand[row] === s.propMap) tables++;
  if (tables !== 1) return;
  const typeIdx = indexPhysicalTypes(types).entries.length;
  types.push({ kind: "func", params: [nullableRef(s.object)], results: [nullableRef(s.propMap)] });
  functions[a.create] = { ...fn, body: [...body.slice(0, make - 2), objectNull(s.propMap), ...body.slice(make + 1)] };
  return (
    functions.push({
      name: "__materialize_array_table",
      exported: false,
      typeIdx,
      locals: [{ name: "properties", type: nullableRef(s.propMap) }],
      body: [
        get(0),
        objectIs(a.type),
        ifEmpty([
          get(0),
          ...slots.flatMap((op) =>
            op.op === "local.get" ? [get(0), objectAs(a.type), recordGet(a.type, a.lengthEntry)] : [op],
          ),
          table,
          tee(1),
          recordSet(s.object, OBJECT_FIELD.props),
          get(1),
          { op: "return" },
        ]),
        objectNull(s.propMap),
      ],
    }) - 1
  );
}
