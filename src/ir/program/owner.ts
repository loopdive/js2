// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitInventory } from "../../shared/contracts/ir-unit-inventory.js";
import type { IrPreparationFailure } from "../../shared/contracts/ir-preparation-failure.js";
import { PreparedIrProgramInvariantError } from "./errors.js";
import type {
  PreparedIrProgramFailure,
  PreparedIrProgramProducerInput,
  PreparedIrProgramOwner,
  PreparedIrSourceLocation,
} from "./prepared-contracts.js";

type OwnedUnits = Pick<PreparedIrProgramProducerInput, "inventory" | "derivedUnits">;

/** Resolve diagnostics through the existing original/derived ownership records. */
export const preparedIrProgramOwner = (input: OwnedUnits, unitId: IrUnitId): PreparedIrProgramOwner | undefined =>
  preparedIrProgramOwners(input)(unitId);

/** (#8962) `preparedIrProgramOwner` for a pass that asks about every unit of `input`. */
export function preparedIrProgramOwners(input: OwnedUnits): (unitId: IrUnitId) => PreparedIrProgramOwner | undefined {
  const { allUnits, terminalUnits, sources } = input.inventory;
  const sourceKeys = new Map(sources.map((source) => [source.id, source.sourceKey]));
  const ownerIds = new Map([...allUnits, ...input.derivedUnits].map((unit) => [unit.id, unit.terminalOwnerId]));
  const terminals = new Map(terminalUnits.map((unit) => [unit.id, unit]));
  return (unitId) => {
    const owner = terminals.get(ownerIds.get(unitId) ?? unitId);
    return owner && locatedOwner(sourceKeys.get(owner.sourceId), owner.id, owner);
  };
}

/** `failure` as a Prepared producer's refusal, owned by the terminal unit around `unitId`. */
export function locatedFailure(
  input: Pick<PreparedIrProgramProducerInput, "inventory" | "derivedUnits">,
  unitId: IrUnitId,
  failure: IrPreparationFailure,
): PreparedIrProgramFailure {
  return failureAt(preparedIrProgramOwner(input, unitId), failure, unitId);
}

/** The owner of a failure: a unit, or (`unitId: null`) source text no unit owns. */
type FailureOwner<U extends IrUnitId | null = IrUnitId | null> = Omit<PreparedIrProgramOwner, "unitId"> & {
  readonly unitId: U;
};

/** A failure owner at `location`, resolved against the inventory's source records. */
export function ownerAt<U extends IrUnitId | null>(
  inventory: IrUnitInventory,
  unitId: U,
  location: PreparedIrSourceLocation,
): FailureOwner<U> | undefined {
  const sourceRecord = inventory.sources.find((record) => record.id === location.sourceId);
  return locatedOwner(sourceRecord?.sourceKey, unitId, location);
}

function locatedOwner<U extends IrUnitId | null>(
  sourceFile: string | undefined,
  unitId: U,
  location: PreparedIrSourceLocation,
): FailureOwner<U> | undefined {
  if (sourceFile === undefined) return undefined;
  const { sourceId, line, column, declarationStart, declarationEnd } = location;
  return Object.freeze({
    unitId,
    sourceFile,
    location: Object.freeze({ sourceId, line, column, declarationStart, declarationEnd }),
  });
}

/** `failure` as a refusal owned by `owner`; `subject` names what was being located when the owner is missing. */
export function failureAt(
  owner: FailureOwner | undefined,
  failure: IrPreparationFailure,
  subject: string,
): PreparedIrProgramFailure {
  if (!owner) {
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      `prepared producer cannot locate ${subject}: ${failure.detail}`,
    );
  }
  // Error instances/callbacks must not escape into the serializable diagnostic contract.
  const { cause: _cause, ...diagnostic } = failure;
  return Object.freeze({ ...diagnostic, unitId: owner.unitId, location: owner.location, sourceFile: owner.sourceFile });
}

/** `failure` as a refusal at what a planning pass was working on: a unit, or the text of a module without units. */
export function diagnosedFailure(
  input: Pick<PreparedIrProgramProducerInput, "inventory" | "derivedUnits">,
  diagnostic: { readonly active: IrUnitId | undefined; readonly unowned?: PreparedIrSourceLocation },
  failure: IrPreparationFailure,
): PreparedIrProgramFailure {
  if (diagnostic.unowned)
    return failureAt(ownerAt(input.inventory, null, diagnostic.unowned), failure, "a module without units");
  if (!diagnostic.active)
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      `source preparation failed without an original owner: ${failure.detail}`,
    );
  return locatedFailure(input, diagnostic.active, failure);
}
