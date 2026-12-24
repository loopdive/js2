// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which numbers a program hands over as words (#8963): an argument or a result that is an int32 or a uint32 in every call
 * goes from function to function as an i32. That takes a function whose callers are all known, since they change with it.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrFunction, IrInstrCall } from "../core/nodes.js";
import { isWordRange } from "./integer-range.js";
import type { ProgramRanges } from "./program-ranges.js";

export interface WordSignature {
  readonly parameters: readonly boolean[];
  readonly result: boolean;
}

const NO_WORDS: WordSignature = { parameters: [], result: false };

export class WordCalls {
  private readonly signatures = new Map<IrUnitId, WordSignature>();

  constructor(functions: readonly IrFunction[], program: ProgramRanges) {
    for (const { unitId } of functions) {
      const ranges = program.callRangesOf(unitId);
      if (!ranges) continue;
      this.signatures.set(unitId, {
        parameters: ranges.parameters.map(isWordRange),
        result: isWordRange(ranges.result),
      });
    }
  }

  signatureOf({ unitId }: IrFunction): WordSignature {
    return this.signatures.get(unitId) ?? NO_WORDS;
  }

  calledBy({ target }: IrInstrCall): WordSignature {
    return (target.binding.kind === "unit" && this.signatures.get(target.binding.unitId)) || NO_WORDS;
  }
}
