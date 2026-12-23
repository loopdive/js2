// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A realm row of `native-source-objects.ts` whose algorithm is a library function the compiler compiles itself
 * (`src/stdlib/`), with the functions it calls as the row's own helpers.
 */
import { F64, type LibraryFunction } from "../../../stdlib/library-function.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { PhysicalFunctionDefinition } from "../../../wasm/physical/module-reservations.js";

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

export const libraryRow = (fn: LibraryFunction) => ({
  signature: signature(fn),
  own: fn.callees.map((callee) => ({
    name: callee.name,
    signature: signature(callee),
    body: (_dependencies: unknown, _tx: unknown, lower: LowerLibraryFunction) => lower(callee, calleesOf(callee, [])),
  })),
  body: (
    _dependencies: unknown,
    _tx: unknown,
    _helpers: unknown,
    own: readonly FuncHandle[],
    lower: LowerLibraryFunction,
  ) => lower(fn, calleesOf(fn, own)),
});
