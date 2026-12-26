// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { type IrInstr, type IrSiteId, mapArray, mapNestedBuffers } from "../core/nodes.js";

/** (#9513) What one instruction became stands where it stood in the source. A part with a place of its own keeps it. */
export function atPlaceOf({ site }: IrInstr, expansion: readonly IrInstr[]): readonly IrInstr[] {
  return site === undefined ? expansion : placed(expansion, site);
}

const placed = (instrs: readonly IrInstr[], site: IrSiteId): readonly IrInstr[] =>
  mapArray(instrs, (instr) =>
    instr.site === undefined ? { ...mapNestedBuffers(instr, (body) => placed(body, site)), site } : instr,
  );
