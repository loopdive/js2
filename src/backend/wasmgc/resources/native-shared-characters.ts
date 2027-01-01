// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  buildCharacterTextDefinition,
  createSharedCharactersType,
  SHARED_CHARACTERS,
} from "../../../runtime/wasmgc/values/shared-characters.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import type { NativeSourceObjectDependencies } from "./native-source-objects.js";

/** (#10779) The table of the shared texts of one character, and the function that makes such a text. */
export function reserveSharedCharacters(
  tx: PhysicalModuleReservations,
  realmKey: string,
  { kernel }: NativeSourceObjectDependencies,
) {
  const key = realmKey + ":shared-characters";
  const strings = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;
  const type = tx.reserveType(key + ":table", createSharedCharactersType(strings));
  const global = tx.reserveGlobal(key, key, { kind: "ref", typeIdx: type.typeIndex }, false);
  const units = { kind: "ref", typeIdx: strings.nativeStrDataTypeIdx } as const;
  const text = tx.reserveFunction(key + ":text", key + ":text", {
    params: [units, { kind: "i32" }],
    results: [{ kind: "externref" }],
  });
  return { strings, type, global, text };
}

export function fillSharedCharacters(
  tx: PhysicalModuleReservations,
  { strings, type, global, text }: ReturnType<typeof reserveSharedCharacters>,
): void {
  tx.fillGlobal(global, [
    { op: "i32.const", value: SHARED_CHARACTERS },
    { op: "sequence.new_default", type: type.typeIndex },
  ]);
  tx.fillFunction(
    text,
    buildCharacterTextDefinition(strings, { type: type.typeIndex, global: tx.physicalIndex(global) }),
  );
}
