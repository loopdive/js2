// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A realm row of `native-source-objects.ts` whose algorithm is a library function the compiler compiles itself
 * (`src/stdlib/`), with the functions it calls as the row's own helpers.
 */
import { F64, type LibraryFunction } from "../../../stdlib/library-function.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { PhysicalFunctionDefinition } from "../../../wasm/physical/module-reservations.js";
import type { NativeSourceObjectOwnHelper, NativeSourceObjectRow } from "./native-source-objects.js";

/** Compiles a library function; `calleeHandle` answers a callee by name. The frontend's, so the realm's owner passes it. */
export type LowerLibraryFunction = (
  fn: LibraryFunction,
  calleeHandle: (name: string) => FuncHandle,
) => PhysicalFunctionDefinition;

const signature = ({ params }: LibraryFunction) => ({ params, results: [F64] });

/** The functions of `callees` by name, reserved as `own`; one that `name` does not list is a fault of its source. */
const calleesOf =
  ({ name, callees }: LibraryFunction, own: readonly FuncHandle[]) =>
  (called: string): FuncHandle => {
    const handle = own[callees.findIndex((callee) => callee.name === called)];
    if (handle === undefined) throw new Error(`library function ${name} does not list its callee ${called}`);
    return handle;
  };

const helpers = new Map<LibraryFunction, NativeSourceObjectOwnHelper>();

/** The one helper of a library function: a realm reserves a helper once, however many rows and helpers call it. */
export function libraryHelper(fn: LibraryFunction): NativeSourceObjectOwnHelper {
  let helper = helpers.get(fn);
  if (!helper) {
    helper = {
      name: fn.name,
      signature: signature(fn),
      needs: fn.callees.map(libraryHelper),
      body: (_dependencies, _tx, needs, lower) => lower(fn, calleesOf(fn, needs)),
    };
    helpers.set(fn, helper);
  }
  return helper;
}

export const libraryRow = (fn: LibraryFunction): NativeSourceObjectRow => ({
  signature: signature(fn),
  own: fn.callees.map(libraryHelper),
  body: (_dependencies, _tx, _helpers, own, lower) => lower(fn, calleesOf(fn, own)),
});
