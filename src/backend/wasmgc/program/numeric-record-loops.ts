// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10523) Decide whether a small program can amortize the wide record helpers.
// This is a cost signal. Only the later layout and marker checks justify a load.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { contains, rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";
import type { CallOperands } from "./call-operands.js";
import type { NativeNumberSlots } from "./number-projection.js";

const loops = seek(["loop"]);

/** Keys read in the same loop on one receiver and consumed by numeric tests. */
export function numericRecordLoops(
  mod: PhysicalModuleStorage<NeutralInstr>,
  calls: CallOperands,
  fused: number,
  numbers: NativeNumberSlots,
) {
  const reads = seek([], mod, { calls: [fused] });
  const result: Set<number>[] = [];
  for (const fn of mod.functions) {
    if (!contains(fn.body, reads)) continue;
    for (const loop of rowsOf(fn.body, loops)) {
      const { op } = siteAt(loop);
      if (op.op !== "loop") continue;
      const body = op.body;
      const tested = new Set<number>();
      const keys = new Map<number, Set<number>>();
      for (let i = 1; i < body.length; i++) {
        const input = body[i - 1]!;
        if (input.op === "local.get" && calls.target(body[i]) === numbers.isNumber) tested.add(input.index);
      }
      for (let i = 3; i + 1 < body.length; i++) {
        const receiver = body[i - 3]!,
          key = body[i - 2]!,
          saved = body[i + 1]!;
        if (
          receiver.op !== "local.get" ||
          key.op !== "global.get" ||
          saved.op !== "local.set" ||
          !tested.has(saved.index) ||
          calls.target(body[i]) !== fused
        )
          continue;
        const group = keys.get(receiver.index) ?? new Set<number>();
        keys.set(receiver.index, group);
        group.add(key.index);
        if (group.size === 2) result.push(group);
      }
    }
  }
  return result;
}
