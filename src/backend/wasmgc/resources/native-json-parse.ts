// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { appendToFreshArray } from "../../../runtime/wasmgc/values/dense-array-bodies.js";
import { denseArrayOperations } from "./native-dense-arrays.js";
import {
  buildJsonFinishRecordDefinition,
  buildJsonRecordFieldDefinition,
  createJsonContainer,
  createJsonRecordType,
  unwrapJsonMember,
} from "../../../runtime/wasmgc/values/json-record-bodies.js";
import { buildJsonParseBodies } from "../../../runtime/wasmgc/values/json-parse-bodies.js";
import { createJsonParseCursorType, JSON_CURSOR_FIELD } from "../../../runtime/wasmgc/values/json-parse-cursor.js";
import { sourceObjectCreate } from "../../../runtime/wasmgc/values/source-object-bodies.js";
import { i32Const, i32Local, localSlotTable, nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  buildJsonNameTest,
  createJsonNamesTypes,
  JSON_NAME_HASHES,
  noKeptNames,
  programNames,
} from "../../../runtime/wasmgc/values/json-names.js";
import { buildJsonParseKey, NAME_CREDIT } from "../../../runtime/wasmgc/values/json-parse-key.js";
import {
  asOrdinaryObject,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { buildOrdinaryObjectNewDataEntry } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-data.js";
import { JSON_ERROR_TEXT } from "../../../stdlib/json/parse-errors.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FunctionReservation, PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { libraryHelper } from "./native-library-rows.js";
import type { NativeSourceObjectDependencies, NativeSourceObjectOwnHelper } from "./native-source-objects.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import { realmErrorThrow } from "./native-realm-error-throw.js";

const extern: ValType = { kind: "externref" },
  any: ValType = { kind: "anyref" },
  i32: ValType = { kind: "i32" };
const local = (index: number): PlainInstr => ({ op: "local.get", index });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });

export function reserveJsonParser(
  tx: PhysicalModuleReservations,
  realmKey: string,
  deps: NativeSourceObjectDependencies,
  reserveOwn: (helper: NativeSourceObjectOwnHelper) => FunctionReservation,
) {
  const key = realmKey + ":json-parse:";
  const strings = nativeBuiltinFunctionRequestDependencies(tx, deps.kernel.requests).strings.layout;
  const fn = (name: string, params: ValType[], results: ValType[]) =>
    tx.reserveFunction(key + name, key + name, { params, results });
  const shape = createJsonParseCursorType(strings.nativeStrDataTypeIdx);
  const nameTypes = createJsonNamesTypes(strings.nativeStrTypeIdx);
  const hashes = tx.reserveType(key + "name-hashes-type", JSON_NAME_HASHES);
  const names = (role: "kept" | "spelled") => {
    const type = tx.reserveType(`${key}${role}-names-type`, nameTypes[role]);
    const name = `${key}${role}-names`;
    const global = (suffix: string, of: typeof type) =>
      tx.reserveGlobal(name + suffix, name + suffix, nullableRef(of.typeIndex), true);
    return { type, global: global("", type), hashes: global("-hashes", hashes) };
  };
  const kept = names("kept");
  const spelled = names("spelled");
  const credit = tx.reserveGlobal(key + "name-credit", key + "name-credit", i32, true);
  const cursor = tx.reserveType(key + "cursor", shape);
  const record = tx.reserveType(key + "parse-record", createJsonRecordType());
  const f = {
    finish: fn("finish-record", [any, { kind: "ref", typeIdx: strings.nativeStrDataTypeIdx }, i32, i32], [any]),
    field: fn("record-field", [extern, i32], [extern]),
    value: fn("value", [any], [any]),
    string: fn("string", [any], [{ kind: "ref", typeIdx: strings.nativeStrTypeIdx }]),
    isName: fn(
      "is-name",
      [nullableRef(strings.hashedStrTypeIdx), nullableRef(strings.nativeStrDataTypeIdx), i32, i32],
      [i32],
    ),
    name: fn("name", [any], [{ kind: "ref", typeIdx: strings.nativeStrTypeIdx }]),
    text: fn("text", [extern, i32], [any]),
    object: fn("object", [i32], [extern]),
    array: fn("array", [i32], [extern]),
    define: fn("define", [extern, extern, extern], []),
    append: fn("append", [extern, extern, i32], []),
    refuse: fn("refuse", [any], []),
  };
  const types = [hashes, kept.type, spelled.type, cursor, record];
  // With UTF-8 storage a literal can be a string of another type.
  const findsLiterals = strings.utf8StrTypeIdx < 0;
  const errorText = reserveOwn(libraryHelper(JSON_ERROR_TEXT));
  return { errorText, types, hashes, kept, spelled, findsLiterals, credit, cursor, f, record };
}

export function fillJsonParser(
  tx: PhysicalModuleReservations,
  p: ReturnType<typeof reserveJsonParser>,
  deps: NativeSourceObjectDependencies,
) {
  const { kernel, values, flatten, arrays } = deps;
  const k = nativeBuiltinFunctionOperands(tx, kernel);
  const { literals, layout: strings } = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings;
  if (!arrays?.indexKey || !kernel.errorCreate)
    throw new Error("JSON.parse requires the realm's Array and SyntaxError");
  const { f } = p;
  const decimal = deps.scanner.decimal.functions;
  const bodies = buildJsonParseBodies({
    jsonPTypeIdx: p.cursor.typeIndex,
    strDataTypeIdx: strings.nativeStrDataTypeIdx,
    strTypeIdx: strings.nativeStrTypeIdx,
    anyStrTypeIdx: strings.anyStrTypeIdx,
    boxBoolTypeIdx: values.types.boxedBoolean.typeIndex,
    createObject: f.object.handle,
    defineOwnProperty: f.define.handle,
    createArray: f.array.handle,
    appendElement: f.append.handle,
    finishRecord: f.finish.handle,
    decimal: { fast: decimal.fast.handle, fromSpan: decimal.fromSpan.handle },
    flattenIdx: flatten.flatten.handle,
    valueFuncIdx: f.value.handle,
    strParseFuncIdx: f.string.handle,
    nameFuncIdx: f.name.handle,
    boxNumber: values.functions.boxNumber.handle,
    refuse: [call(f.refuse.handle), { op: "unreachable" }],
  });
  const ofCursor = (field: keyof typeof JSON_CURSOR_FIELD): NeutralInstr[] => [
    local(0),
    { op: "object.as", type: p.cursor.typeIndex },
    { op: "record.get", type: p.cursor.typeIndex, field: JSON_CURSOR_FIELD[field] },
  ];
  tx.fillFunction(f.refuse, {
    locals: [],
    body: realmErrorThrow("SyntaxError")(k, kernel)([
      ...ofCursor("data"),
      ...ofCursor("start"),
      ...ofCursor("end"),
      call(p.errorText.handle),
    ]),
  });
  for (const role of ["value", "string", "text"] as const) tx.fillFunction(f[role], bodies[role]);
  const spelled = programNames(
    strings,
    { names: p.spelled.type.typeIndex, hashes: p.hashes.typeIndex },
    literals.flatMap((row) =>
      row.kind === "global" && p.findsLiterals ? [[row.text, tx.physicalIndex(row.global)] as const] : [],
    ),
  );
  tx.fillProgramGlobal(p.spelled.global, spelled.names);
  tx.fillProgramGlobal(p.spelled.hashes, spelled.hashes);
  tx.fillGlobal(p.kept.global, noKeptNames(p.kept.type.typeIndex));
  tx.fillGlobal(p.kept.hashes, noKeptNames(p.hashes.typeIndex));
  tx.fillGlobal(p.credit, [{ op: "i32.const", value: NAME_CREDIT.full }]);
  tx.fillFunction(f.isName, buildJsonNameTest(strings));
  const names = ({ type, global, hashes }: typeof p.kept) => ({
    type: type.typeIndex,
    global: tx.physicalIndex(global),
    hashes: tx.physicalIndex(hashes),
  });
  tx.fillFunction(
    f.name,
    buildJsonParseKey({
      cursor: p.cursor.typeIndex,
      hashesType: p.hashes.typeIndex,
      kept: names(p.kept),
      spelled: names(p.spelled),
      credit: tx.physicalIndex(p.credit),
      strings,
      isName: f.isName.handle,
      string: f.string.handle,
    }),
  );
  const record = p.record.typeIndex;
  tx.fillFunction(f.finish, buildJsonFinishRecordDefinition(record, strings.nativeStrTypeIdx));
  tx.fillFunction(f.field, buildJsonRecordFieldDefinition(record));
  tx.fillFunction(
    f.object,
    createJsonContainer(
      sourceObjectCreate({
        objectTypeIdx: deps.layouts.object.typeIndex,
        objectPrototype: kernel.functions.objectPrototype.handle,
        createWithPrototype: deps.storage.createWithPrototype.handle,
      }),
      record,
      k,
    ),
  );
  tx.fillFunction(f.array, createJsonContainer([{ op: "f64.const", value: 0 }, call(arrays.create.handle)], record, k));
  const { at, locals } = localSlotTable(3, {
    object: { name: "object", type: nullableRef(deps.layouts.object.typeIndex) },
    load: i32Local("load"),
    capacity: i32Local("capacity"),
    sequence: i32Local("sequence"),
  });
  tx.fillFunction(f.define, {
    locals,
    body: [
      ...unwrapJsonMember(record, k, 0, 2, [local(1)]),
      local(0),
      ...asOrdinaryObject(deps.layouts.object.typeIndex),
      { op: "local.set", index: at.object },
      // No code but the parser's has seen the object. A name that is there already keeps its place and gets the value.
      ...buildOrdinaryObjectNewDataEntry(
        {
          objectTypeIdx: deps.layouts.object.typeIndex,
          objGrowIdx: deps.storage.grow.handle,
          objInsertIdx: deps.storage.insert.handle,
        },
        at,
        {
          key: [local(1)],
          value: [local(2), { op: "value.to_object" }],
          attributes: [i32Const(flags.writable | flags.enumerable | flags.configurable)],
        },
      ),
    ],
  });
  tx.fillFunction(f.append, {
    locals: [],
    body: [
      ...unwrapJsonMember(record, k, 0, 1, [local(2), call(arrays.indexKey.handle)]),
      ...appendToFreshArray(denseArrayOperations(arrays.dense), [local(0)], [local(1)]),
    ],
  });
}
