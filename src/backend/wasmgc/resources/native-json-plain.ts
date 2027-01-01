// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9239) The writer of plain data (`json-plain-bodies.ts`): one pack with its own types, as the parser is. */
import {
  buildJsonArray,
  buildJsonClose,
  buildJsonMemberName,
  buildJsonMemberValue,
  buildJsonObject,
  buildJsonPlainPrototype,
  buildJsonPlainText,
  buildJsonQuotedKey,
  buildJsonValue,
  createJsonOrderType,
  type JsonPlainOperands,
} from "../../../runtime/wasmgc/values/json-plain-bodies.js";
import {
  buildJsonAppend,
  buildJsonInteger,
  buildJsonRoom,
  buildJsonString,
  buildJsonUnits,
  createJsonOutputType,
} from "../../../runtime/wasmgc/values/json-output-bodies.js";
import { ensureBuiltinRealm } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { globalGet, nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { ValType } from "../../../wasm/model/instructions.js";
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
  const out = nullableRef(output.typeIndex);
  const text: ValType = { kind: "ref", typeIdx: strings.anyStrTypeIdx };
  const name = nullableRef(strings.nativeStrTypeIdx);
  const fn = (name: string, params: ValType[], results: ValType[] = []) =>
    tx.reserveFunction(key + name, key + name, { params, results });
  const functions = {
    text: fn("text", [EXTERNREF], [EXTERNREF]),
    room: fn("room", [out, I32], [{ kind: "ref", typeIdx: strings.nativeStrDataTypeIdx }]),
    units: fn("units", [out, I64, I32]),
    append: fn("append", [out, text]),
    integer: fn("integer", [out, I32]),
    string: fn("string", [out, text, I32, I32]),
    value: fn("value", [out, ANYREF, I32], [I32]),
    object: fn("object", [out, ANYREF, I32], [I32]),
    plainPrototype: fn("plain-prototype", [out, nullableRef(layouts.object.typeIndex)], [I32]),
    close: fn("close", [out, I32], [I32]),
    quotedKey: fn("quoted-key", [ANYREF], [name]),
    memberName: fn("member-name", [out, name, I32], [I32]),
    memberValue: fn("member-value", [out, ANYREF, I32, I32, I32], [I32]),
    ...(arrays ? { array: fn("array", [out, ANYREF, I32], [I32]) } : {}),
  };
  return { types: [order, output], order, output, functions };
}

export function fillJsonPlainWriter(
  tx: PhysicalModuleReservations,
  { order, output, functions }: ReturnType<typeof reserveJsonPlainWriter>,
  dependencies: NativeSourceObjectDependencies,
  toJsonKey: readonly NeutralInstr[],
  numberToString: FunctionReservation,
) {
  const { kernel, layouts, values, wrappers, arrays, flatten } = dependencies;
  const k = nativeBuiltinFunctionOperands(tx, kernel);
  const { array } = functions;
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
    numberToString: numberToString.handle,
    room: functions.room.handle,
    units: functions.units.handle,
    append: functions.append.handle,
    integer: functions.integer.handle,
    string: functions.string.handle,
    value: functions.value.handle,
    object: functions.object.handle,
    plainPrototype: functions.plainPrototype.handle,
  };
  tx.fillFunction(functions.text, buildJsonPlainText(d));
  tx.fillFunction(functions.room, buildJsonRoom(d));
  tx.fillFunction(functions.units, buildJsonUnits(d));
  tx.fillFunction(functions.append, buildJsonAppend(d));
  tx.fillFunction(functions.integer, buildJsonInteger(d));
  tx.fillFunction(functions.string, buildJsonString(d));
  tx.fillFunction(functions.value, buildJsonValue(d));
  tx.fillFunction(functions.object, buildJsonObject(d));
  tx.fillFunction(functions.plainPrototype, buildJsonPlainPrototype(d));
  tx.fillFunction(functions.close, buildJsonClose(d));
  tx.fillFunction(functions.quotedKey, buildJsonQuotedKey(d));
  tx.fillFunction(functions.memberName, buildJsonMemberName(d));
  tx.fillFunction(functions.memberValue, buildJsonMemberValue(d));
  if (array && d.arrays) tx.fillFunction(array, buildJsonArray(d, d.arrays));
}
