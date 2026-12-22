// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { reserveJsonReviver, fillJsonReviver } from "./native-json-reviver.js";
import { createJsonContainer, unwrapJsonMember } from "../../../runtime/wasmgc/values/json-reviver-bodies.js";
import {
  decimalMulAdd,
  decimalCompare,
  decimalSubtract,
  decimalRounded,
  decimalFromSpan,
} from "../../../runtime/wasmgc/values/decimal-to-binary64.js";
import { NATIVE_ERROR_CONSTRUCTORS } from "../../../runtime/contracts/native-realm-catalog.js";
import { buildJsonParseBodies, createJsonParseCursorType } from "../../../runtime/wasmgc/values/json-parse-bodies.js";
import {
  CREATE_DATA_PROPERTY as DATA,
  sourceObjectCreate,
} from "../../../runtime/wasmgc/values/source-object-bodies.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeSourceObjectDependencies } from "./native-source-objects.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";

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
  const cursor = tx.reserveType(key + "cursor", {
    ...shape,
    fields: [...shape.fields, { name: "capture", type: i32, mutable: false }],
  });
  const reviver = reserveJsonReviver(tx, key, strings.nativeStrDataTypeIdx);
  const limbs = tx.reserveType(key + "decimal-limbs", {
    kind: "array",
    name: "$DecimalMagnitude",
    element: i32,
    mutable: true,
  });
  const magnitude: ValType = { kind: "ref", typeIdx: limbs.typeIndex };
  const decimal = {
    mulAdd: fn("decimal-mul-add", [magnitude, i32, i32], []),
    compare: fn("decimal-compare", [magnitude, magnitude], [i32]),
    subtract: fn("decimal-subtract", [magnitude, magnitude], []),
    rounded: fn("decimal-rounded", [magnitude, magnitude, i32], [{ kind: "i64" }]),
    fromSpan: fn(
      "decimal-from-span",
      [{ kind: "ref", typeIdx: strings.nativeStrDataTypeIdx }, i32, i32],
      [{ kind: "f64" }],
    ),
  };
  const f = {
    value: fn("value", [any], [any]),
    string: fn("string", [any], [{ kind: "ref", typeIdx: strings.nativeStrTypeIdx }]),
    text: fn("text", [extern, i32], [any]),
    object: fn("object", [i32], [extern]),
    array: fn("array", [i32], [extern]),
    define: fn("define", [extern, extern, extern], []),
    append: fn("append", [extern, extern, i32], []),
  };
  return { cursor, f, decimal, limbs, reviver };
}

export function fillJsonParser(
  tx: PhysicalModuleReservations,
  p: ReturnType<typeof reserveJsonParser>,
  deps: NativeSourceObjectDependencies,
) {
  const { kernel, values, flatten, arrays } = deps;
  const k = nativeBuiltinFunctionOperands(tx, kernel);
  const strings = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;
  if (!arrays?.indexKey || !kernel.errorCreate)
    throw new Error("JSON.parse requires the realm's Array and SyntaxError");
  const createError = kernel.errorCreate.handle;
  const { f, decimal } = p;
  const bindings = {
    limbs: p.limbs.typeIndex,
    chars: strings.nativeStrDataTypeIdx,
    mulAdd: decimal.mulAdd.handle,
    compare: decimal.compare.handle,
    subtract: decimal.subtract.handle,
    rounded: decimal.rounded.handle,
  };
  tx.fillFunction(decimal.mulAdd, decimalMulAdd(bindings.limbs));
  tx.fillFunction(decimal.compare, decimalCompare(bindings.limbs));
  tx.fillFunction(decimal.subtract, decimalSubtract(bindings.limbs));
  tx.fillFunction(decimal.rounded, decimalRounded(bindings));
  tx.fillFunction(decimal.fromSpan, decimalFromSpan(bindings));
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
    finishRecord: p.reviver.f.finish.handle,
    numberFromSpan: decimal.fromSpan.handle,
    flattenIdx: flatten.flatten.handle,
    valueFuncIdx: f.value.handle,
    strParseFuncIdx: f.string.handle,
    throwSyntaxError: (message) => [
      ...k.text(message),
      { op: "i32.const", value: NATIVE_ERROR_CONSTRUCTORS.indexOf("SyntaxError") },
      call(createError),
      { op: "throw", tagIdx: k.exceptionTag },
      { op: "unreachable" },
    ],
  });
  for (const role of ["value", "string", "text"] as const)
    tx.fillFunction(f[role], {
      locals: bodies[role].locals.map(({ type }, i) => ({ name: role + i, type })),
      body: bodies[role].body,
    });
  const record = p.reviver.record.typeIndex;
  fillJsonReviver(tx, p.reviver, deps, f.object.handle, f.text.handle);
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
  tx.fillFunction(f.define, {
    locals: [],
    body: [
      ...unwrapJsonMember(record, k, 0, 2, [local(1)]),
      local(0),
      local(1),
      local(2),
      { op: "f64.const", value: DATA },
      call(k.defineDataBody),
      { op: "drop" },
    ],
  });
  tx.fillFunction(f.append, {
    locals: [],
    body: [
      ...unwrapJsonMember(record, k, 0, 1, [local(2), call(arrays.indexKey.handle)]),
      local(0),
      local(2),
      call(arrays.indexKey.handle),
      local(1),
      { op: "value.null" },
      { op: "value.null" },
      { op: "f64.const", value: DATA },
      { op: "i32.const", value: 1 },
      call(arrays.define.handle),
      { op: "drop" },
    ],
  });
}
