// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10696) Another object with the same contents, for code that cannot tell the two apart. */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { forkAllocInInstr } from "../analysis/alloc-registry.js";
import type {
  IrInstr,
  IrInstrClassGet,
  IrInstrClassNew,
  IrInstrCoerceFromExternref,
  IrInstrCoerceToExternref,
  IrValueId,
} from "../core/nodes.js";

/** A reference of another type to the same object (`isView`), or (#10959) to the vector that the object is. */
export type View = IrInstrCoerceToExternref | IrInstrCoerceFromExternref | IrInstrClassGet;

/** `object`, made like `creation`, with what `reads` answer in its fields. */
export function equalObject(
  creation: IrInstrClassNew,
  reads: readonly IrInstr[],
  object: IrValueId,
  registry?: AllocSiteRegistry,
): { readonly instrs: IrInstr[]; readonly object: IrValueId } {
  const args = reads.map(({ result }) => result!);
  return { instrs: [...reads, forkAllocInInstr({ ...creation, args, result: object }, registry)], object };
}

/** The same `views`, each after the one it views, of the object that `renamed` gives for theirs. Adds them to `renamed`. */
export const viewsAgain = (
  views: readonly View[],
  renamed: Map<IrValueId, IrValueId>,
  fresh: () => IrValueId,
): View[] =>
  views.map((view) => {
    const result = fresh();
    renamed.set(view.result!, result);
    return { ...view, value: renamed.get(view.value)!, result };
  });
