// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The body of a function once more, for a second version of it. */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { irValueTypes } from "../analysis/value-types.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { mapArray, mapNestedBuffers, type IrBlock, type IrFunction, type IrInstr, type IrSiteId } from "../nodes.js";
import { forkAllocInInstr } from "./alloc-discipline.js";

/** valueCount is the next free id. Earlier passes can leave holes, and
 * the code size budget counts the definitions left in this body. */
export function fitsValueBudget(fn: IrFunction, limit: number) {
  return limit > 0 && (fn.valueCount <= limit || irValueTypes(fn).size <= limit);
}

/** Preserves the places of the source and gives a generated one its new owner. */
function siteFor(site: IrSiteId | undefined, ownerUnitId: IrUnitId): IrSiteId | undefined {
  const origin = site?.origin;
  return origin?.kind === "generated" && "ownerUnitId" in origin ? { origin: { ...origin, ownerUnitId } } : site;
}

/** Allocations of a copy are its own, those in nested buffers too. */
function copied(instr: IrInstr, ownerUnitId: IrUnitId, registry: AllocSiteRegistry | undefined): IrInstr {
  const site = siteFor(instr.site, ownerUnitId);
  const located = site === instr.site ? instr : { ...instr, site: site! };
  let forked: IrInstr;
  if (registry && located.alloc !== undefined && site?.origin) {
    const allocation = registry.resolve(located.alloc);
    forked =
      allocation === null ? located : { ...located, alloc: registry.fresh(allocation.kind, allocation.type, site) };
  } else {
    forked = forkAllocInInstr(located, registry);
  }
  return mapNestedBuffers(forked, (body) => mapArray(body, (child) => copied(child, ownerUnitId, registry)));
}

/** The blocks of `fn` as those of `ownerUnitId`. */
export function copiedBlocks(fn: IrFunction, ownerUnitId: IrUnitId, registry?: AllocSiteRegistry): readonly IrBlock[] {
  return fn.blocks.map((block) => {
    const site = siteFor(block.terminator.site, ownerUnitId);
    return {
      ...block,
      instrs: block.instrs.map((instr) => copied(instr, ownerUnitId, registry)),
      terminator: site === block.terminator.site ? block.terminator : { ...block.terminator, site: site! },
    };
  });
}
