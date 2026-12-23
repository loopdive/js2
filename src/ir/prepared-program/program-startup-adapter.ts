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

/** The one function that runs the startup units, and the library's, which runs before them. */
export interface StartupAdapter {
  readonly own?: FunctionReservation;
  readonly library?: FunctionReservation;
}

const SIGNATURE = { params: [], results: [] };

/** A library always has its function, so that a program on top of it can call it without knowing what it does. */
export function reserveStartupAdapter(
  reservations: PhysicalModuleReservations,
  plan: PhysicalSetupPlan,
  role: LibraryRole | undefined,
): StartupAdapter {
  const library = role && reservations.reserveFunction("physical:library-startup", "__library_init", SIGNATURE);
  if (role === "library") return { own: library };
  if (!library && !plan.startup.units.length) return {};
  const own = reservations.reserveFunction("physical:startup-adapter", "__module_init", SIGNATURE, "program");
  return { own, library };
}

function fail(detail: string): never {
  throw new PreparedIrProgramInvariantError("emission-failed", `program emission: ${detail}`);
}

/** Only a program starts itself or publishes its start; a library leaves both to the program. */
export function fillStartupAdapter(
  { own, library }: StartupAdapter,
  plan: PhysicalSetupPlan,
  slots: ReadonlyMap<IrUnitId, FunctionReservation>,
  reservations: PhysicalModuleReservations,
  role: LibraryRole | undefined,
): void {
  if (!own) return;
  const targets = plan.startup.units.map(
    (unitId) => slots.get(unitId) ?? fail(`startup unit ${unitId} has no reserved slot`),
  );
  const body = [...(library ? [library] : []), ...targets].map(
    ({ handle }): Instr => ({ op: "call", funcIdx: handle }),
  );
  reservations.fillFunction(own, { locals: [], body });
  if (role === "library") return;
  if (plan.startup.adapter === "deferred-export")
    reservations.defineExport("publication:startup", "__module_init", own);
  else if (plan.startup.adapter === "wasm-start" || library) reservations.defineStart(own);
  else fail(`startup adapter ${plan.startup.adapter} has executable units but no materialization`);
}
