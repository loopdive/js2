// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr } from "../core/nodes.js";
import type { FixedParts } from "./fixed-parts.js";
import type { PackedFunction } from "./packed-function.js";

/**
 * (#9921) `ask` as a question about a row of columns, which is asked once for each fixed part. `ask` may look at
 * nothing that is no part of it: operands, nested buffers, result, site and allocation differ between instructions
 * with the same part. Nobody may write to an answer.
 */
export function askedByPart<Answer>(ask: (instr: IrInstr) => Answer): (packed: PackedFunction, row: number) => Answer {
  const known = new WeakMap<FixedParts, Answer[]>();
  let parts: FixedParts | undefined;
  let answers: Answer[] = [];
  return (packed, row) => {
    if (packed.parts !== parts) {
      parts = packed.parts;
      answers = known.get(parts) ?? [];
      known.set(parts, answers);
    }
    const part = packed.part[row]!;
    const answer = answers[part];
    return answer !== undefined ? answer : (answers[part] = ask(packed.sources[row]!));
  };
}
