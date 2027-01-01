// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9239) The writer of plain data (`json-plain-bodies.ts`): one pack with its own types, as the parser is. */
import {
  buildJsonArray,
  buildJsonClose,
  buildJsonContainer,
  buildJsonMemberName,
  buildJsonMemberValue,
  buildJsonObject,
  buildJsonPlainPrototype,
  buildJsonPlainText,
  buildJsonQuotedKey,
  buildJsonValue,
  createJsonKeptRoomType,
  createJsonOrderType,
  keptOrder,
  type JsonPlainOperands,
} from "../../../runtime/wasmgc/values/json-plain-bodies.js";
import {
  buildJsonNumber,
  buildJsonInteger,
  buildJsonRoom,
  buildJsonString,
  buildJsonUnit,
  buildJsonUnits,
  createJsonOutputType,
} from "../../../runtime/wasmgc/values/json-output-bodies.js";
import {
  buildJsonKnownObject,
  buildJsonFindTable,
  buildJsonKnownTable,
  buildJsonLearnTable,
  createJsonMemberType,
  createJsonTablesType,
  createJsonTableType,
  type JsonKnownTables,
  noKeptTables,
  noMisses,
  noSigns,
} from "../../../runtime/wasmgc/values/json-known-tables.js";
import { ensureBuiltinRealm } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { globalGet, nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { FuncHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FunctionReservation, PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { stringLayout } from "./native-builtin-function-requests.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import type { NativeSourceObjectDependencies } from "./native-source-objects.js";

const EXTERNREF: ValType = { kind: "externref" };
const ANYREF: ValType = { kind: "anyref" };
const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };

export function reserveJsonPlainWriter(
  tx: PhysicalModuleReservations,
  realmKey: string,
  { kernel, arrays, layouts }: NativeSourceObjectDependencies,
) {
  const key = `${realmKey}:json-plain:`;
  const strings = stringLayout(tx, kernel);
  const order = tx.reserveType(`${key}order`, createJsonOrderType());
  const output = tx.reserveType(
    `${key}output`,
    createJsonOutputType(strings.nativeStrDataTypeIdx, order.typeIndex, layouts.object.typeIndex),
  );
  const member = tx.reserveType(`${key}member`, createJsonMemberType(strings.nativeStrTypeIdx));
  const table = tx.reserveType(`${key}table`, createJsonTableType(member.typeIndex));
  const tables = tx.reserveType(`${key}tables`, createJsonTablesType(table.typeIndex));
  const room = tx.reserveType(`${key}kept-room-type`, createJsonKeptRoomType(strings.nativeStrDataTypeIdx));
  const global = (name: string, type: ValType) => tx.reserveGlobal(key + name, key + name, type, true);
  const orders = nullableRef(order.typeIndex);
  const globals = {
    kept: global("kept-tables", nullableRef(tables.typeIndex)),
    misses: global("table-misses", orders),
    signs: global("table-signs", orders),
    unknown: global("unknown-tables", I32),
    order: global("kept-order", orders),
    room: global("kept-room", nullableRef(room.typeIndex)),
  };
  const out = nullableRef(output.typeIndex);
  const object = nullableRef(layouts.object.typeIndex);
  const text: ValType = { kind: "ref", typeIdx: strings.anyStrTypeIdx };
  const name = nullableRef(strings.nativeStrTypeIdx);
  const fn = (name: string, params: ValType[], results: ValType[] = []) =>
    tx.reserveFunction(key + name, key + name, { params, results });
  const functions = {
    text: fn("text", [EXTERNREF], [EXTERNREF]),
    room: fn("room", [out, I32], [{ kind: "ref", typeIdx: strings.nativeStrDataTypeIdx }]),
    units: fn("units", [out, I64, I32]),
    unit: fn("unit", [out, I32]),
    number: fn("number", [out, { kind: "f64" }]),
    integer: fn("integer", [out, I32]),
    string: fn("string", [out, text, I32, I32]),
    longString: fn("long-string", [out, text, I32, I32]),
    value: fn("value", [out, ANYREF], [I32]),
    container: fn("container", [out, ANYREF, I32], [I32]),
    object: fn("object", [out, ANYREF, I32], [I32]),
    plainPrototype: fn("plain-prototype", [out, object], [I32]),
    knownTable: fn("known-table", [object], [nullableRef(table.typeIndex)]),
    findTable: fn("find-table", [object], [nullableRef(table.typeIndex)]),
    learnTable: fn("learn-table", [object], [nullableRef(table.typeIndex)]),
    knownObject: fn("known-object", [out, object, nullableRef(table.typeIndex), I32], [I32]),
    close: fn("close", [out, I32], [I32]),
    quotedKey: fn("quoted-key", [ANYREF], [name]),
    memberName: fn("member-name", [out, name, I32], [I32]),
    memberValue: fn("member-value", [out, ANYREF, I32, I32, I32], [I32]),
    ...(arrays ? { array: fn("array", [out, ANYREF, I32], [I32]) } : {}),
  };
  return {
    types: [order, output, member, table, tables, room],
    order,
    output,
    known: { member, table, tables },
    room,
    globals,
    functions,
  };
}

export function fillJsonPlainWriter(
  tx: PhysicalModuleReservations,
  { order, output, known, room, globals, functions }: ReturnType<typeof reserveJsonPlainWriter>,
  dependencies: NativeSourceObjectDependencies,
  toJsonKey: readonly NeutralInstr[],
  numberToBuffer: FunctionReservation,
) {
  const { kernel, layouts, values, wrappers, arrays, flatten } = dependencies;
  const k = nativeBuiltinFunctionOperands(tx, kernel);
  const { array } = functions;
  const handles = Object.fromEntries(Object.entries(functions).map(([name, { handle }]) => [name, handle])) as Record<
    Exclude<keyof typeof functions, "array">,
    FuncHandle
  >;
  const d: JsonPlainOperands = {
    strings: stringLayout(tx, kernel),
    output: output.typeIndex,
    order: order.typeIndex,
    objectTypeIdx: layouts.object.typeIndex,
    mapTypeIdx: layouts.propMap.typeIndex,
    entryTypeIdx: layouts.propEntry.typeIndex,
    anyValueTypeIdx: values.types.anyValue.typeIndex,
    boxedNumberTypeIdx: values.types.boxedNumber.typeIndex,
    boxedBooleanTypeIdx: values.types.boxedBoolean.typeIndex,
    wrapperTypes: wrappers ? Object.values(wrappers.layouts.types).map(({ typeIndex }) => typeIndex) : [],
    ensureRealm: ensureBuiltinRealm(k),
    objectPrototype: [globalGet(k.objectPrototype)],
    ...(arrays && array
      ? {
          arrays: { types: arrays.dense.types, write: array.handle },
        }
      : {}),
    toJsonKey,
    flatten: flatten.flatten.handle,
    findOwn: k.findOrdinary,
    arrayIndex: k.arrayIndex,
    hashKey: k.hashKey,
    numberToBuffer: numberToBuffer.handle,
    ...handles,
    keptRoom: { type: room.typeIndex, global: tx.physicalIndex(globals.room) },
    keptOrder: tx.physicalIndex(globals.order),
    tableTypeIdx: known.table.typeIndex,
  };
  const tables: JsonKnownTables = {
    member: known.member.typeIndex,
    table: known.table.typeIndex,
    tables: known.tables.typeIndex,
    kept: tx.physicalIndex(globals.kept),
    misses: tx.physicalIndex(globals.misses),
    signs: tx.physicalIndex(globals.signs),
    unknown: tx.physicalIndex(globals.unknown),
    find: handles.findTable,
    learn: handles.learnTable,
  };
  tx.fillGlobal(globals.kept, noKeptTables(tables.tables));
  tx.fillGlobal(globals.misses, noMisses(d.order));
  tx.fillGlobal(globals.signs, noSigns(d.order));
  tx.fillGlobal(globals.unknown, [{ op: "i32.const", value: 0 }]);
  tx.fillGlobal(globals.order, keptOrder(d.order));
  tx.fillGlobal(globals.room, [
    { op: "i32.const", value: 1 },
    { op: "sequence.new_default", type: room.typeIndex },
  ]);
  tx.fillFunction(functions.knownTable, buildJsonKnownTable(tables));
  tx.fillFunction(functions.findTable, buildJsonFindTable(d, tables));
  tx.fillFunction(functions.learnTable, buildJsonLearnTable(d, tables));
  tx.fillFunction(functions.knownObject, buildJsonKnownObject(d, tables));
  tx.fillFunction(functions.text, buildJsonPlainText(d));
  tx.fillFunction(functions.room, buildJsonRoom(d));
  tx.fillFunction(functions.units, buildJsonUnits(d));
  tx.fillFunction(functions.unit, buildJsonUnit(d));
  tx.fillFunction(functions.number, buildJsonNumber(d));
  tx.fillFunction(functions.integer, buildJsonInteger(d));
  tx.fillFunction(functions.string, buildJsonString(d, "short"));
  tx.fillFunction(functions.longString, buildJsonString(d, "long"));
  tx.fillFunction(functions.container, buildJsonContainer(d));
  tx.fillFunction(functions.value, buildJsonValue(d));
  tx.fillFunction(functions.object, buildJsonObject(d));
  tx.fillFunction(functions.plainPrototype, buildJsonPlainPrototype(d));
  tx.fillFunction(functions.close, buildJsonClose(d));
  tx.fillFunction(functions.quotedKey, buildJsonQuotedKey(d));
  tx.fillFunction(functions.memberName, buildJsonMemberName(d));
  tx.fillFunction(functions.memberValue, buildJsonMemberValue(d));
  if (array && d.arrays) tx.fillFunction(array, buildJsonArray(d, d.arrays));
}
