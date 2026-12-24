// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7934) The realm's Symbol functions over the native carrier (`symbol-realm-bodies.ts`), in
 * `native-realm-regexp-accessors.ts`' shape: the contracts the source objects bind (the carrier test, a new Symbol
 * with the realm's next id, a Symbol's description), each where the program calls it, and %Symbol.prototype%'s
 * `description` getter (§20.4.3.2), the algorithm its kernel entry calls
 * (`NativeBuiltinFunctionDependencies.algorithms`) where the realm holds it. A read of `description` the IR does not
 * answer itself reaches the getter through the realm's [[Get]]: on a Symbol once the program holds the prototype, on
 * the prototype itself, or as the getter function of the property's descriptor.
 */
import type { OrdinaryObjectRuntimeFeature } from "../../../ir/runtime/contracts/manifest.js";
import { SYMBOL_DESCRIPTION_GETTER_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import { builtinFailure, builtinUndefined } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionPropertyOperands } from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import {
  LAST_WELL_KNOWN_SYMBOL_ID,
  buildIsSymbolDefinition,
  buildSymbolCreateDefinition,
  buildSymbolForDefinition,
  buildSymbolKeyForDefinition,
  buildSymbolDescriptionDefinition,
  buildSymbolDescriptionGetterDefinition,
} from "../../../runtime/wasmgc/values/symbol-realm-bodies.js";
import type { FunctionReservation, PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeSymbolCarrierReservations } from "./native-symbol-carrier.js";

import type { RealmWrapperKind } from "../../../runtime/wasmgc/values/primitive-wrapper-bodies.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** Whether a realm whose intrinsics are `intrinsics` holds the getter. */
export const holdsSymbolDescriptionGetter = (intrinsics: readonly string[]): boolean =>
  intrinsics.includes(SYMBOL_DESCRIPTION_GETTER_ID);

/** The Symbol functions a program that calls `features` in a realm of `intrinsics` needs, each reserved. */
export function reserveNativeRealmSymbols(
  tx: PhysicalModuleReservations,
  key: string,
  features: readonly OrdinaryObjectRuntimeFeature[],
  intrinsics: readonly string[],
  symbols: NativeSymbolCarrierReservations,
  equals: FunctionReservation,
) {
  const reserve = (name: string, results: typeof EXT | typeof I32) =>
    tx.reserveFunction(`${key}:${name}`, `__realm_symbol_${name}`, { params: [EXT], results: [results] });
  const called = (feature: OrdinaryObjectRuntimeFeature) => features.includes(feature);
  const isSymbol = called("js.object.is-symbol") ? reserve("is", I32) : undefined;
  const symbolFor = called("js.object.symbol-for") ? reserve("for", EXT) : undefined;
  const keyFor = called("js.object.symbol-key-for") ? reserve("key_for", EXT) : undefined;
  const table = symbols.types.internArray.typeIndex;
  const registry =
    (symbolFor || keyFor) &&
    tx.reserveGlobal(`${key}:registry`, "__symbol_registry", { kind: "ref_null", typeIdx: table }, true);
  const create = called("js.object.symbol-create") || symbolFor ? reserve("create", EXT) : undefined;
  /** The last id the realm gave a Symbol: it counts new ones up from the last well-known id. */
  const lastId = create && tx.reserveGlobal(`${key}:last-id`, "__symbol_last_id", I32, true);
  const description = called("js.object.symbol-description") ? reserve("description", EXT) : undefined;
  const getter = holdsSymbolDescriptionGetter(intrinsics) ? reserve("description_getter", EXT) : undefined;

  function fill(
    kernel: BuiltinFunctionPropertyOperands,
    d: { readonly anyStringTypeIdx: number; readonly wrapper: RealmWrapperKind | undefined },
  ): void {
    const symbol = symbols.types.symbol.typeIndex;
    if (isSymbol) tx.fillFunction(isSymbol, buildIsSymbolDefinition(symbol));
    if (create && lastId) {
      tx.fillGlobal(lastId, [{ op: "i32.const", value: LAST_WELL_KNOWN_SYMBOL_ID }]);
      tx.fillFunction(create, buildSymbolCreateDefinition(symbol, d.anyStringTypeIdx, tx.physicalIndex(lastId)));
    }
    if (registry) {
      tx.fillGlobal(registry, [{ op: "object.null", type: table }]);
      const operands = { symbol, table, global: tx.physicalIndex(registry) };
      if (symbolFor && create)
        tx.fillFunction(
          symbolFor,
          buildSymbolForDefinition(operands, d.anyStringTypeIdx, equals.handle, create.handle),
        );
      if (keyFor) tx.fillFunction(keyFor, buildSymbolKeyForDefinition(operands));
    }
    if (description)
      tx.fillFunction(description, buildSymbolDescriptionDefinition(symbol, d.anyStringTypeIdx, kernel.text));
    if (getter)
      tx.fillFunction(
        getter,
        buildSymbolDescriptionGetterDefinition(
          symbol,
          d.anyStringTypeIdx,
          kernel.text,
          builtinUndefined(kernel),
          builtinFailure(kernel),
          d.wrapper,
        ),
      );
  }
  return Object.freeze({
    isSymbol,
    create,
    symbolFor,
    keyFor,
    description,
    algorithms: Object.freeze<Record<string, FunctionReservation>>(
      getter ? { [SYMBOL_DESCRIPTION_GETTER_ID]: getter } : {},
    ),
    functions: Object.freeze(
      [isSymbol, create, symbolFor, keyFor, description, getter].flatMap((token) => (token ? [token] : [])),
    ),
    globals: Object.freeze([lastId, registry].flatMap((token) => (token ? [token] : []))),
    fill,
  });
}
