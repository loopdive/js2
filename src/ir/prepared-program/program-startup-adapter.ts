// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  fillModuleBoundary,
  reserveModuleBoundary,
  type ModuleBoundary,
} from "../../backend/wasmgc/program/module-boundary.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModulePrefix } from "../../wasm/physical/module-prefix.js";
import type {
  FunctionReservation,
  PhysicalFunctionSignature,
  PhysicalModuleReservations,
} from "../../wasm/physical/module-reservations.js";
import type { IrUnitId } from "../identity.js";
import { emissionFailed } from "../program/errors.js";
import type { PhysicalSetupPlan } from "./program-physical-plan.js";

/** (#8710) Whether the module is a library, or is on top of one. */
export type LibraryRole = "library" | "on-library" | undefined;

/** (#8710) What an emission is for: a library, or a program on top of the one given. */
export type LibraryLink = "library" | PhysicalModulePrefix;

export interface ProgramStart {
  /** The program's own startup units. */
  readonly units: readonly FunctionReservation[];
  /**
   * `[__library_init]` in a library, `[__library_values, __library_init]` in a program on one. The first stores what
   * the program knows and the library's bodies read (#8718), the second runs the library's startup units. A library
   * always has it, so that a program can call it without knowing what it does. Neither a Wasm start nor an export
   * names it: only a program starts itself.
   */
  readonly library: readonly FunctionReservation[];
  readonly boundary: ModuleBoundary | undefined;
}

type Declared = PhysicalSetupPlan["functions"][number];
const SIGNATURE = { params: [], results: [] };

function reserveLibraryStart(tx: PhysicalModuleReservations, role: LibraryRole): readonly FunctionReservation[] {
  if (!role) return [];
  const init = tx.reserveFunction("physical:library-startup", "__library_init", SIGNATURE);
  if (role === "library") return [init];
  return [tx.reserveFunction("physical:library-values", "__library_values", SIGNATURE, "program"), init];
}

/**
 * (#8016) The start-up function after every other slot and, in a module that keeps its life cycle, an entry for each
 * exported unit, reserved with the unit's own signature so that both share one function type. The library's start runs
 * before the program's own units, and gives a program without one a start.
 */
export function reserveProgramStart(
  plan: PhysicalSetupPlan,
  slots: ReadonlyMap<IrUnitId, FunctionReservation>,
  physicalSignature: (declared: Declared) => PhysicalFunctionSignature,
  tx: PhysicalModuleReservations,
  role: LibraryRole,
): ProgramStart {
  const slot = (unitId: IrUnitId) => slots.get(unitId) ?? emissionFailed(`boundary unit ${unitId} has no slot`);
  const { adapter, guarded } = plan.startup;
  const units = plan.startup.units.map(slot);
  const library = reserveLibraryStart(tx, role);
  if (role === "library") return { units, library, boundary: undefined };
  if (adapter === "none") {
    if (units.length) emissionFailed("startup units have no invocation adapter");
    if (!library.length) return { units, library, boundary: undefined };
  }
  const declared = new Map(plan.functions.map((fn) => [fn.bindingId, fn] as const));
  const exported = guarded
    ? plan.exports.flatMap((row) => {
        if (row.space !== "function") return [];
        const fn = declared.get(row.canonicalBindingId) ?? emissionFailed(`export ${row.externalName} has no unit`);
        return [{ unit: slot(fn.unitId), signature: physicalSignature(fn) }];
      })
    : undefined;
  const invocation = adapter === "none" ? "wasm-start" : adapter;
  return {
    units,
    library,
    boundary: reserveModuleBoundary(tx, { startup: [...library, ...units], invocation, exported }),
  };
}

/** After every other body, which may name a start value. */
export function fillProgramStart(tx: PhysicalModuleReservations, start: ProgramStart, role: LibraryRole): void {
  if (start.boundary) fillModuleBoundary(tx, start.boundary);
  if (!role) return;
  const body: LoweredInstr[] =
    role === "library"
      ? start.units.map(({ handle }) => ({ op: "call", funcIdx: handle }))
      : tx
          .startValues()
          .flatMap(({ token, value }) => [...value, { op: "global.set", index: tx.physicalIndex(token) }]);
  tx.fillFunction(start.library[0]!, { locals: [], body });
}
