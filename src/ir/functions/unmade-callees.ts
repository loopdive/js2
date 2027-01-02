// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#11112) Direct calls of constant functions (`constant-callees.ts`) that the program lacks: the code that would make
 * such a function was refused or is never reached, which only the lowering of the whole unit shows. Its name then stays
 * uninitialized, and reading it throws before the call. The call itself goes through the closure, as any other does.
 */
import type { IrFunction, IrInstrCall, IrInstrClosureCall } from "../core/nodes.js";
import type { IrUnitId } from "../identity.js";
import { changeInstruction } from "../packed/edits.js";
import { onPacked } from "../packed/reading.js";

interface LoweredUnit {
  readonly main: IrFunction;
  readonly lifted: readonly IrFunction[];
}

/** `lowered` without direct calls of those of the functions `called` that are not in it. */
export function throughClosures<T extends LoweredUnit>(lowered: T, called: ReadonlySet<IrUnitId>): T {
  const unmade = new Set(called);
  for (const { unitId } of lowered.lifted) unmade.delete(unitId);
  if (unmade.size === 0) return lowered;
  const isUnmade = ({ target: { binding } }: IrInstrCall): boolean =>
    binding.kind === "unit" && unmade.has(binding.unitId);
  const change = (fn: IrFunction): IrFunction =>
    onPacked(fn, (packed) => {
      let isChanged = false;
      for (const instr of packed.inOrder()) {
        const call = packed.sources[instr]!;
        if (call.kind !== "call" || !isUnmade(call)) continue;
        const { target: _, args, ...rest } = call;
        const [callee, ...given] = args;
        changeInstruction(packed, instr, {
          ...rest,
          kind: "closure.call",
          callee: callee!,
          args: given,
        } satisfies IrInstrClosureCall);
        isChanged = true;
      }
      return isChanged;
    });
  return { ...lowered, main: change(lowered.main), lifted: lowered.lifted.map(change) };
}
