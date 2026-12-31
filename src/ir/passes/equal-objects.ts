// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10696) Another object with the same contents, for code that cannot tell the two apart. */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { forkAllocInInstr } from "../analysis/alloc-registry.js";
import type { IrInstr, IrInstrClassNew, IrValueId } from "../core/nodes.js";
import type { IrClassFieldDescriptor } from "../core/types.js";

/** `object`, made like `creation`, with the contents that `read` reads. */
export function equalObject(
  creation: IrInstrClassNew,
  read: (field: IrClassFieldDescriptor) => IrInstr,
  object: IrValueId,
  registry?: AllocSiteRegistry,
): { readonly instrs: IrInstr[]; readonly object: IrValueId } {
  const reads = creation.shape.fields.map(read);
  const args = reads.map(({ result }) => result!);
  return { instrs: [...reads, forkAllocInInstr({ ...creation, args, result: object }, registry)], object };
}

/** The same `views`, each after the one it views, of the object that `renamed` gives for theirs. Adds them to `renamed`. */
export const viewsAgain = (
  views: readonly IrInstr[],
  renamed: Map<IrValueId, IrValueId>,
  fresh: () => IrValueId,
): IrInstr[] =>
  views.map((view) => {
    const result = fresh();
    renamed.set(view.result!, result);
    return { ...view, value: renamed.get((view as IrInstr & { value: IrValueId }).value)!, result } as IrInstr;
  });
