// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9460) Which ways of a decoded function lead out of a loop to the code behind it. */
import { closesBlock, opensBlock } from "../wasm/code-immediates.js";
import { OP } from "./opcodes.js";

export interface DecodedBody {
  readonly opcodes: readonly number[];
  /** How many blocks each `br` and `br_if` leaves, by its place among the opcodes. */
  readonly depths: ReadonlyMap<number, number>;
}

/** A block around some code. The outermost one is the function, which has neither. */
export interface OpenBlock {
  readonly opener?: number;
  /** The place of its `end`. */
  readonly end?: number;
}

export class LoopExits {
  readonly #body: DecodedBody;
  /** The place of the `end` of each block, by the place where it opens. */
  readonly ends: ReadonlyMap<number, number>;

  constructor(body: DecodedBody) {
    this.#body = body;
    this.ends = blockEnds(body.opcodes);
  }

  /** Whether a jump out of `depth` of the `blocks` leaves a loop. One to the start of a loop goes round it. */
  byJump(blocks: readonly OpenBlock[], depth: number): boolean {
    const target = blocks.length - 1 - depth;
    // A jump out of the function leads to no code of it.
    if (target <= 0) return false;
    if (blocks.slice(target + 1).some(({ opener }) => opener === OP.loop)) return true;
    const { opener, end } = blocks[target]!;
    return opener !== OP.loop && this.from(blocks.slice(0, target), end! + 1);
  }

  /** Whether the code at the place `at`, directly in the last of the `blocks`, does nothing but leave a loop. */
  from(blocks: readonly OpenBlock[], at: number): boolean {
    const { opcodes, depths } = this.#body;
    for (let i = blocks.length - 1; i > 0; i--) {
      const { opener, end } = blocks[i]!;
      if (opcodes[at] === OP.br) return this.byJump(blocks.slice(0, i + 1), depths.get(at)!);
      if (at !== end && opcodes[at] !== OP.else) return false;
      if (opener === OP.loop) return true;
      at = end! + 1;
    }
    return false;
  }
}

function blockEnds(opcodes: readonly number[]): ReadonlyMap<number, number> {
  const ends = new Map<number, number>();
  const open: number[] = [];
  for (const [i, op] of opcodes.entries()) {
    if (opensBlock(op)) open.push(i);
    else if (closesBlock(op) && open.length > 0) ends.set(open.pop()!, i);
  }
  return ends;
}
