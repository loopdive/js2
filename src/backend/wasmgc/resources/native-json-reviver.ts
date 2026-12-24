// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { buildJsonReviverBodies, type ReviverBodies } from "../../../runtime/wasmgc/values/json-reviver-bodies.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import { nativeRealmOwnKeyListDefinition } from "./native-realm-arrays.js";
import { proxyOperand } from "./native-realm-proxies.js";
import type { NativeSourceObjectDependencies } from "./native-source-objects.js";

const ext: ValType = { kind: "externref" },
  any: ValType = { kind: "anyref" },
  i32: ValType = { kind: "i32" };
export function reserveJsonReviver(tx: PhysicalModuleReservations, key: string, chars: number) {
  const fn = (name: string, params: ValType[], results: ValType[]) =>
    tx.reserveFunction(key + name, key + name, { params, results });
  // Immutable private record. Only the children dictionary is populated while parsing;
  // neither that dictionary nor the record is reachable by user code.
  const record = tx.reserveType(key + "parse-record", {
    kind: "struct",
    name: "$JsonParseRecord",
    fields: ["value", "children", "source"].map((name) => ({ name, type: ext, mutable: false })),
  });
  return {
    record,
    f: {
      finish: fn("finish-record", [any, { kind: "ref", typeIdx: chars }, i32, i32], [any]),
      parse: fn("parse-with-reviver", [ext, ext], [ext]),
      names: fn("enumerable-names", [ext], [ext]),
      walk: fn("internalize-property", [ext, ext, ext, ext], [ext]),
      apply: fn("apply-revived-property", [ext, ext, ext], []),
    },
  };
}
type Pack = ReturnType<typeof reserveJsonReviver>;

export function fillJsonReviver(
  tx: PhysicalModuleReservations,
  pack: Pack,
  deps: NativeSourceObjectDependencies,
  create: number,
  text: number,
) {
  const { kernel, arrays, values } = deps,
    k = nativeBuiltinFunctionOperands(tx, kernel),
    r = pack.record.typeIndex,
    f = pack.f;
  if (!arrays?.indexKey || !deps.reviverCall)
    throw new Error("JSON reviver requires realm array keys and the program's method-three dispatcher");
  const strings = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;
  const b: ReviverBodies = {
    k,
    ...proxyOperand(tx, deps),
    record: r,
    create,
    read: kernel.functions.get.handle,
    names: f.names.handle,
    walk: f.walk.handle,
    apply: f.apply.handle,
    invoke: deps.reviverCall.handle,
    unboxNumber: values.functions.unboxNumber.handle,
    indexKey: arrays.indexKey.handle,
    arrayDefine: arrays.define.handle,
    deleteOwn: kernel.functions.deleteOwn.handle,
    ownDescriptor: kernel.functions.ownDescriptor.handle,
    isExtensible: kernel.functions.isExtensible.handle,
    ownElement: deps.buffers?.typedArrays?.ownElements.descriptor.handle,
  };
  const bodies = buildJsonReviverBodies(b, text, strings.nativeStrTypeIdx);
  for (const role of ["finish", "walk", "apply", "parse"] as const) tx.fillFunction(f[role], bodies[role]);
  tx.fillFunction(f.names, nativeRealmOwnKeyListDefinition(tx, kernel, arrays, "js.object.own-enumerable-names"));
}
