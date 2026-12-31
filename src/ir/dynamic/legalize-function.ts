// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Chooses the operations of the runtime for the dynamic values of one function, or refuses it where there is none. */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { ownRefusal } from "../control-flow/abort-bodies.js";
import type { IrFunction } from "../core/nodes.js";
import { IrUnsupportedError } from "../outcomes.js";
import { iterateSingleValues } from "../passes/single-value-iterations.js";
import { copyInBlocks } from "../program/block-copy-loops.js";
import { DynamicValueGap, legalizeDynamicValues } from "../program/dynamic-value-legalization.js";
import { legalizeDynamicAllocations } from "../program/dynamic-carrier-types.js";
import { guardNumberLoops } from "../program/guarded-number-loops.js";
import { holdsFamily, type LegalizationProgram } from "../program/dynamic-value-kinds.js";
import { retargetNumberToString } from "../program/number-to-string-target.js";
import { byUnit } from "./number-functions.js";
import type { RefusalOwners } from "./source-dynamic-contracts.js";
import type { SourceDynamicProvenance } from "./source-dynamic-provenance.js";

/** A gap is the refusal of the function it was met in. */
export function ownedGap<T>(fn: IrFunction, owners: RefusalOwners, step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (!(error instanceof DynamicValueGap)) throw error;
    throw ownRefusal(
      new IrUnsupportedError("type-resolution-unsupported", "build", error.message),
      owners.sourceOf(fn.unitId),
    );
  }
}

/** `fn`'s own operations on the dynamic value, legalized: a gap is its refusal, a run-time abort its site. */
export function legalizeOwnDynamicValues(
  fn: IrFunction,
  allocations: AllocSiteRegistry,
  program: LegalizationProgram,
  owners: RefusalOwners,
  { isNumberFunction }: Pick<SourceDynamicProvenance, "isNumberFunction">,
): IrFunction {
  return ownedGap(fn, owners, () => {
    const copied = copyInBlocks(iterateSingleValues(fn, program), allocations, program);
    const guarded = guardNumberLoops(copied, allocations, {
      holdsTypedArrays: holdsFamily(program, "typedArray"),
      isNumberFunction: byUnit(isNumberFunction, owners),
    });
    return legalizeDynamicValues(guarded, allocations, program, (reason, shared) =>
      owners.abortSite(fn, reason, shared),
    );
  });
}

/** {@link legalizeOwnDynamicValues} for a function that a pass made, which is lowered from no source. */
export function legalizeDerivedFunction(
  fn: IrFunction,
  allocations: AllocSiteRegistry,
  program: LegalizationProgram,
  owners: RefusalOwners,
  provenance: Pick<SourceDynamicProvenance, "isNumberFunction">,
): IrFunction {
  const legalized = legalizeOwnDynamicValues(retargetNumberToString(fn), allocations, program, owners, provenance);
  legalizeDynamicAllocations([legalized], allocations);
  return legalized;
}
