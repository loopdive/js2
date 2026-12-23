// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8718) The keys a Script gives the global object: the kernel's globals for them, and the program's function that
// fills them. Only that function depends on the program.

import {
  buildGlobalScriptKeysFill,
  type GlobalScriptKeyTable,
} from "../../../runtime/wasmgc/values/global-script-keys.js";
import { GLOBAL_OBJECT_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import type { BuiltinFunctionPropertyOperands } from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import type { GlobalScriptKeys } from "../../../shared/contracts/provided-global-name.js";
import type { GlobalReservation, PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeBuiltinObject } from "./native-builtin-function-requests.js";

export interface NativeGlobalScriptKeys {
  readonly table: GlobalReservation;
  readonly enumerated?: GlobalReservation;
}

const keysOf = (objects: readonly NativeBuiltinObject[] | undefined) =>
  objects?.find(({ globalKeys }) => globalKeys)?.globalKeys;

const roles = (objects: readonly NativeBuiltinObject[] | undefined): readonly (keyof NativeGlobalScriptKeys)[] => {
  const keys = keysOf(objects);
  return keys ? ["table", ...(keys.hidden ? ["enumerated" as const] : [])] : [];
};

const resourceKey = (key: string, role: string): string => `${key}:script-keys:${role}`;

export const nativeGlobalScriptKeyNames = (key: string, objects: readonly NativeBuiltinObject[] | undefined) =>
  roles(objects).map((role) => resourceKey(key, role));

export function reserveNativeGlobalScriptKeys(
  tx: PhysicalModuleReservations,
  key: string,
  objects: readonly NativeBuiltinObject[] | undefined,
): NativeGlobalScriptKeys | undefined {
  const reserved = roles(objects).map((role) => {
    const name = resourceKey(key, role);
    return [role, tx.reserveGlobal(name, name, { kind: "externref" }, true)] as const;
  });
  return reserved.length
    ? (Object.freeze(Object.fromEntries(reserved)) as unknown as NativeGlobalScriptKeys)
    : undefined;
}

/** The kernel's operand for them. */
export function globalScriptKeyTable(
  tx: PhysicalModuleReservations,
  { table, enumerated }: NativeGlobalScriptKeys,
  objects: readonly (NativeBuiltinObject & { readonly global: number })[],
): GlobalScriptKeyTable {
  const { global: object, properties, globalKeys } = objects.find((row) => row.globalKeys)!;
  const stored = new Set(properties.map(({ key }) => key));
  return {
    object,
    table: tx.physicalIndex(table),
    ...(enumerated && {
      enumeration: {
        object: tx.physicalIndex(enumerated),
        hidden: globalKeys!.hidden!.filter((name) => !stored.has(name)),
      },
    }),
  };
}

/** The program's function that fills them, which its start calls before the program's first statement. */
export function reserveGlobalScriptKeysFill(
  tx: PhysicalModuleReservations,
  key: string,
  { source, keys }: { readonly source: string; readonly keys: GlobalScriptKeys },
) {
  const name = resourceKey(key, `fill:${source}`);
  const start = tx.reserveFunction(name, name, { params: [], results: [] }, "program");
  return Object.freeze({
    start,
    fill(kernel: BuiltinFunctionPropertyOperands): void {
      const { global } = kernel.objects.find(({ id }) => id === GLOBAL_OBJECT_ID)!;
      tx.fillFunction(start, buildGlobalScriptKeysFill(kernel, global, keys));
    },
  });
}
