// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NATIVE_ERROR_CONSTRUCTORS } from "../../../runtime/contracts/native-realm-catalog.js";
import { buildJsonParseBodies, createJsonParseCursorType } from "../../../runtime/wasmgc/values/json-parse-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { sourceObjectCreate } from "../../../runtime/wasmgc/values/source-object-bodies.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeSourceObjectDependencies } from "./native-source-objects.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";

const extern: ValType = { kind: "externref" },
  any: ValType = { kind: "anyref" },
  i32: ValType = { kind: "i32" };
export const INVALID_JSON = "Invalid JSON text";
const DATA =
  flags.writableSpecified |
  flags.enumerableSpecified |
  flags.configurableSpecified |
  flags.hasValue |
  flags.writable |
  flags.enumerable |
  flags.configurable;
const local = (index: number): Instr => ({ op: "local.get", index });
const call = (funcIdx: number): Instr => ({ op: "call", funcIdx });

export function reserveJsonParser(
  tx: PhysicalModuleReservations,
  realmKey: string,
  deps: NativeSourceObjectDependencies,
) {
  const key = realmKey + ":json-parse:";
  const strings = nativeBuiltinFunctionRequestDependencies(tx, deps.kernel.requests).strings.layout;
  const fn = (name: string, params: ValType[], results: ValType[]) =>
    tx.reserveFunction(key + name, key + name, { params, results });
  const cursor = tx.reserveType(key + "cursor", createJsonParseCursorType(strings.nativeStrDataTypeIdx));
  const f = {
    value: fn("value", [any], [any]),
    string: fn("string", [any], [{ kind: "ref", typeIdx: strings.nativeStrTypeIdx }]),
    text: fn("text", [extern], [any]),
    object: fn("object", [], [extern]),
    array: fn("array", [], [extern]),
    define: fn("define", [extern, extern, extern], []),
    append: fn("append", [extern, extern, i32], []),
  };
  return { cursor, f };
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
  const { f } = p;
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
    numberFromText: deps.scanner.toNumber.handle,
    flattenIdx: flatten.flatten.handle,
    valueFuncIdx: f.value.handle,
    strParseFuncIdx: f.string.handle,
    throwSyntaxError: () => [
      ...k.text(INVALID_JSON),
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
  tx.fillFunction(f.object, {
    locals: [],
    body: sourceObjectCreate({
      objectTypeIdx: deps.layouts.object.typeIndex,
      objectPrototype: kernel.functions.objectPrototype.handle,
      createWithPrototype: deps.storage.createWithPrototype.handle,
    }),
  });
  tx.fillFunction(f.array, { locals: [], body: [{ op: "f64.const", value: 0 }, call(arrays.create.handle)] });
  tx.fillFunction(f.define, {
    locals: [],
    body: [local(0), local(1), local(2), { op: "f64.const", value: DATA }, call(k.defineDataBody), { op: "drop" }],
  });
  tx.fillFunction(f.append, {
    locals: [],
    body: [
      local(0),
      local(2),
      call(arrays.indexKey.handle),
      local(1),
      { op: "ref.null.extern" },
      { op: "ref.null.extern" },
      { op: "f64.const", value: DATA },
      { op: "i32.const", value: 1 },
      call(arrays.define.handle),
      { op: "drop" },
    ],
  });
}
