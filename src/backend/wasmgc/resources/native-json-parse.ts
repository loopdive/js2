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
import { buildJsonParseBodies, createJsonParseCursorType } from "../../../runtime/wasmgc/values/json-parse-bodies.js";
import { sourceObjectCreate } from "../../../runtime/wasmgc/values/source-object-bodies.js";
import {
  i32Const,
  i32Local,
  localSlotTable,
  nullableRef,
  objectNull,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { buildJsonParseKey, createJsonNamesType, programNames } from "../../../runtime/wasmgc/values/json-parse-key.js";
import {
  asOrdinaryObject,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { buildOrdinaryObjectNewDataEntry } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-data.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeSourceObjectDependencies } from "./native-source-objects.js";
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
) {
  const key = realmKey + ":json-parse:";
  const strings = nativeBuiltinFunctionRequestDependencies(tx, deps.kernel.requests).strings.layout;
  const fn = (name: string, params: ValType[], results: ValType[]) =>
    tx.reserveFunction(key + name, key + name, { params, results });
  const shape = createJsonParseCursorType(strings.nativeStrDataTypeIdx);
  const names = tx.reserveType(key + "names", createJsonNamesType(strings.nativeStrTypeIdx));
  const fields: StructTypeDef["fields"] = [...shape.fields, { name: "capture", type: i32, mutable: false }];
  const namesField = fields.push({ name: "names", type: nullableRef(names.typeIndex), mutable: true }) - 1;
  const cursor = tx.reserveType(key + "cursor", { ...shape, fields });
  const record = tx.reserveType(key + "parse-record", createJsonRecordType());
  const f = {
    finish: fn("finish-record", [any, { kind: "ref", typeIdx: strings.nativeStrDataTypeIdx }, i32, i32], [any]),
    field: fn("record-field", [extern, i32], [extern]),
    value: fn("value", [any], [any]),
    string: fn("string", [any], [{ kind: "ref", typeIdx: strings.nativeStrTypeIdx }]),
    name: fn("name", [any], [{ kind: "ref", typeIdx: strings.nativeStrTypeIdx }]),
    text: fn("text", [extern, i32], [any]),
    object: fn("object", [i32], [extern]),
    array: fn("array", [i32], [extern]),
    define: fn("define", [extern, extern, extern], []),
    append: fn("append", [extern, extern, i32], []),
  };
  const known = tx.reserveGlobal(key + "program-names", key + "program-names", nullableRef(names.typeIndex), true);
  return { types: [names, cursor, record], known, cursor, names, namesField, f, record };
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
  const throwSyntaxError = realmErrorThrow("SyntaxError")(k, kernel);
  const { f } = p;
  const decimal = deps.scanner.decimal.functions;
  const bodies = buildJsonParseBodies({
    jsonPTypeIdx: p.cursor.typeIndex,
    strDataTypeIdx: strings.nativeStrDataTypeIdx,
    strTypeIdx: strings.nativeStrTypeIdx,
    anyStrTypeIdx: strings.anyStrTypeIdx,
    boxBoolTypeIdx: values.types.boxedBoolean.typeIndex,
    boxNumTypeIdx: values.types.boxedNumber.typeIndex,
    createObject: f.object.handle,
    defineOwnProperty: f.define.handle,
    createArray: f.array.handle,
    appendElement: f.append.handle,
    indexedAppend: true,
    checkSimpleEscapes: true,
    finishRecord: f.finish.handle,
    decimal: { fast: decimal.fast.handle, fromSpan: decimal.fromSpan.handle },
    flattenIdx: flatten.flatten.handle,
    valueFuncIdx: f.value.handle,
    strParseFuncIdx: f.string.handle,
    nameFuncIdx: f.name.handle,
    cursorFields: [objectNull(p.names.typeIndex)],
    boxNumber: values.functions.boxNumber.handle,
    throwSyntaxError: (message) => [...throwSyntaxError(message), { op: "unreachable" }],
  });
  for (const role of ["value", "string", "text"] as const) tx.fillFunction(f[role], bodies[role]);
  tx.fillProgramGlobal(
    p.known,
    programNames(
      strings,
      p.names.typeIndex,
      // With UTF-8 storage a literal can be a string of another type.
      literals.flatMap((row) =>
        row.kind === "global" && strings.utf8StrTypeIdx < 0 ? [[row.text, tx.physicalIndex(row.global)] as const] : [],
      ),
    ),
  );
  tx.fillFunction(
    f.name,
    buildJsonParseKey({
      cursor: p.cursor.typeIndex,
      namesField: p.namesField,
      names: p.names.typeIndex,
      programNames: tx.physicalIndex(p.known),
      strings,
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
