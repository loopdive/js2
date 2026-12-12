// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7934) %Symbol.prototype%'s getter (§20.4.3.2), `__realm_symbol_description(this)`: the algorithm its kernel entry
 * calls (`NativeBuiltinFunctionDependencies.algorithms`), in `native-realm-regexp-accessors.ts`' shape. A read of
 * `description` the IR does not answer itself reaches it through the realm's [[Get]]: on a Symbol once the program
 * holds the prototype, on the prototype itself, or as the getter function of the property's descriptor.
 */
import { SYMBOL_DESCRIPTION_GETTER_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import { builtinFailure, builtinUndefined } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionPropertyOperands } from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import { buildSymbolDescriptionGetterDefinition } from "../../../runtime/wasmgc/values/symbol-realm-bodies.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeSymbolCarrierReservations } from "./native-symbol-carrier.js";

const EXT = { kind: "externref" } as const;

/** Whether a realm whose intrinsics are `intrinsics` holds the getter. */
export const holdsSymbolDescriptionGetter = (intrinsics: readonly string[]): boolean =>
  intrinsics.includes(SYMBOL_DESCRIPTION_GETTER_ID);

/** The getter of %Symbol.prototype%, reserved. */
export function reserveNativeRealmSymbolAccessors(tx: PhysicalModuleReservations, key: string) {
  const description = tx.reserveFunction(`${key}:description`, "__realm_symbol_description", {
    params: [EXT],
    results: [EXT],
  });

  function fill(
    kernel: BuiltinFunctionPropertyOperands,
    d: { readonly symbols: NativeSymbolCarrierReservations; readonly anyStringTypeIdx: number },
  ): void {
    tx.fillFunction(
      description,
      buildSymbolDescriptionGetterDefinition(
        d.symbols.types.symbol.typeIndex,
        d.anyStringTypeIdx,
        kernel.text,
        builtinUndefined(kernel),
        builtinFailure(kernel),
      ),
    );
  }
  return Object.freeze({
    algorithms: Object.freeze({ [SYMBOL_DESCRIPTION_GETTER_ID]: description }),
    functions: Object.freeze([description]),
    fill,
  });
}
