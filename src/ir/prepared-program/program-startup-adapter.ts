// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { Instr } from "../../wasm/model/instructions.js";
import type { PhysicalModulePrefix } from "../../wasm/physical/module-prefix.js";
import type { FunctionReservation, PhysicalModuleReservations } from "../../wasm/physical/module-reservations.js";
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import type { LibraryRole } from "../program/prepared-contracts.js";
import type { PhysicalSetupPlan } from "./program-physical-plan.js";

/** (#8710) What an emission is for: a library, or a program on top of the one given. */
export type LibraryLink = "library" | PhysicalModulePrefix;

export const libraryRole = (link: LibraryLink | undefined): LibraryRole | undefined =>
  link && (link === "library" ? link : "on-library");

/** The one function that runs the startup units, and the functions it calls before them. */
export interface StartupAdapter {
  readonly own?: FunctionReservation;
  readonly before: readonly FunctionReservation[];
}

const SIGNATURE = { params: [], results: [] };

/**
 * A library always has its function, so that a program on top of it can call it without knowing what it does. `realm`:
 * (#8718) the realm's own start, which gives the global object the program's names.
 */
export function reserveStartupAdapter(
  reservations: PhysicalModuleReservations,
  plan: PhysicalSetupPlan,
  role: LibraryRole | undefined,
  realm: FunctionReservation | undefined,
): StartupAdapter {
  const library = role && reservations.reserveFunction("physical:library-startup", "__library_init", SIGNATURE);
  const before = realm ? [realm] : [];
  if (role === "library") return { own: library, before };
  if (library) before.unshift(library);
  if (!before.length && !plan.startup.units.length) return { before };
  return {
    own: reservations.reserveFunction("physical:startup-adapter", "__module_init", SIGNATURE, "program"),
    before,
  };
}

function fail(detail: string): never {
  throw new PreparedIrProgramInvariantError("emission-failed", `program emission: ${detail}`);
}

/** Only a program starts itself or publishes its start; a library leaves both to the program. */
export function fillStartupAdapter(
  { own, before }: StartupAdapter,
  plan: PhysicalSetupPlan,
  slots: ReadonlyMap<IrUnitId, FunctionReservation>,
  reservations: PhysicalModuleReservations,
  role: LibraryRole | undefined,
): void {
  if (!own) return;
  const targets = plan.startup.units.map(
    (unitId) => slots.get(unitId) ?? fail(`startup unit ${unitId} has no reserved slot`),
  );
  const body = [...before, ...targets].map(({ handle }): Instr => ({ op: "call", funcIdx: handle }));
  reservations.fillFunction(own, { locals: [], body });
  if (role === "library") return;
  if (plan.startup.adapter === "deferred-export")
    reservations.defineExport("publication:startup", "__module_init", own);
  else if (plan.startup.adapter === "wasm-start" || before.length) reservations.defineStart(own);
  else fail(`startup adapter ${plan.startup.adapter} has executable units but no materialization`);
}
