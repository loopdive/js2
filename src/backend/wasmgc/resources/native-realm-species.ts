// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8108) The `get [Symbol.species]` getters the realm holds, in `native-realm-symbols.ts`' shape: one function
 * `__realm_species(this) -> this`, the algorithm each held getter's kernel entry calls
 * (`NativeBuiltinFunctionDependencies.algorithms`).
 */
import { SPECIES_CONSTRUCTORS, speciesGetterId } from "../../../shared/contracts/realm-species.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";

const EXT = { kind: "externref" } as const;

/** The species getter the realm of `intrinsics` holds, reserved where it holds one. */
export function reserveNativeRealmSpecies(tx: PhysicalModuleReservations, key: string, intrinsics: readonly string[]) {
  const getters = SPECIES_CONSTRUCTORS.map(speciesGetterId).filter((id) => intrinsics.includes(id));
  if (getters.length === 0) return undefined;
  const getter = tx.reserveFunction(`${key}:species`, "__realm_species", { params: [EXT], results: [EXT] });
  return Object.freeze({
    algorithms: Object.freeze(Object.fromEntries(getters.map((id) => [id, getter]))),
    functions: Object.freeze([getter]),
    fill(): void {
      tx.fillFunction(getter, { locals: [], body: [{ op: "local.get", index: 0 }] });
    },
  });
}
