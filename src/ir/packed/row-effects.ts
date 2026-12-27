// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { addEffects, ownEffectsOf, type IrEffects } from "../analysis/effects.js";
import { askedByPart } from "./by-part.js";
import { Part } from "./fixed-parts.js";
import type { PackedFunction } from "./packed-function.js";

const ownEffectsOfRow = askedByPart(ownEffectsOf);

/** (#9921) `effectsOf` for the rows of one function. Nobody may write to an answer. */
export class RowEffects {
  /** Of the rows with buffers. */
  readonly #known = new Map<number, IrEffects>();

  constructor(readonly packed: PackedFunction) {}

  of(row: number): IrEffects {
    const { packed } = this;
    if (!(packed.flagsOf(row) & Part.holdsBuffers)) return ownEffectsOfRow(packed, row);
    let effects = this.#known.get(row);
    if (effects === undefined) this.#known.set(row, (effects = this.#withBuffers(row)));
    return effects;
  }

  /** To be told when something inside of `row` changes. */
  forget(row: number): void {
    this.#known.delete(row);
  }

  #withBuffers(row: number): IrEffects {
    const effects = ownEffectsOf(this.packed.sources[row]!);
    this.packed.forEachBuffer(row, (first) => {
      for (let nested = first; nested >= 0; nested = this.packed.next[nested]!) addEffects(effects, this.of(nested));
    });
    return effects;
  }
}
