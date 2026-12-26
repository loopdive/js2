// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { asBlockId, type IrBlock, type IrBranch, type IrFunction, type IrTerminator } from "../nodes.js";

/**
 * `fn` with only `blocks`, which still have their old ids and branch to them. The verifier wants `blocks[i].id === i`,
 * so each one gets its place as its id. A branch to a block that is gone is a bug of the pass that dropped it.
 */
export function withOnlyBlocks(fn: IrFunction, blocks: readonly IrBlock[]): IrFunction {
  const places = new Map(blocks.map((block, place) => [block.id, asBlockId(place)]));
  const moved = ({ target, args }: IrBranch): IrBranch => {
    const place = places.get(target);
    if (place === undefined) throw new Error(`ir/passes: branch to missing block ${target as number} in ${fn.name}`);
    return { target: place, args };
  };
  const retargeted = (t: IrTerminator): IrTerminator => {
    switch (t.kind) {
      case "return":
      case "unreachable":
        return t;
      case "br":
        return { ...t, branch: moved(t.branch) };
      case "br_if":
        return { ...t, ifTrue: moved(t.ifTrue), ifFalse: moved(t.ifFalse) };
    }
  };
  return {
    ...fn,
    blocks: blocks.map((block, place) => ({
      ...block,
      id: asBlockId(place),
      terminator: retargeted(block.terminator),
    })),
  };
}
