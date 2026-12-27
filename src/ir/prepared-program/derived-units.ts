// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The units that passes add to a program. Each belongs to the owner of the unit it is made from. */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrSyntheticUnitProvenance } from "../identity.js";
import {
  preparedIrProgramOwners,
  PreparedIrProgramInvariantError,
  type PreparedIrProgramOwner,
  type PreparedIrProgramProducerInput,
} from "./program.js";
import type { ProgramAbiDerivedUnitRecord } from "./program-abi.js";

export class DerivedUnits {
  /** The program's own ones first. */
  readonly records: ProgramAbiDerivedUnitRecord[];
  readonly #ownerOf: (unitId: IrUnitId) => PreparedIrProgramOwner | undefined;
  readonly #owners = new Map<IrUnitId, PreparedIrProgramOwner>();

  constructor(input: Pick<PreparedIrProgramProducerInput, "inventory" | "derivedUnits">) {
    this.records = [...input.derivedUnits];
    this.#ownerOf = preparedIrProgramOwners(input);
  }

  add(unit: IrSyntheticUnitProvenance): void {
    const owner = this.#owners.get(unit.parentId) ?? this.#ownerOf(unit.parentId);
    if (!owner)
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `${unit.role} ${unit.id} has no original owner`,
      );
    this.#owners.set(unit.id, owner);
    this.records.push({ ...unit, sourceId: owner.location.sourceId, terminalOwnerId: owner.unitId });
  }
}
