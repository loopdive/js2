// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8495) Runs neighbouring iterations of an inner loop side by side, in the lanes of a Wasm vector:
 *
 *     for (; j + 1 < n; j += 2) c[j .. j+1] = c[j .. j+1] + (x, x) * b[j .. j+1];
 *     for (; j < n; j++) …                                       // the old loop, for the rest
 *
 * `side-by-side-loop.ts` proves that the iterations are independent. That proof names no machine; the lanes do, so this
 * pass runs only where Wasm's 128 bits are the widest there is (`CompileOptions.laneWidth`).
 */
import { type Lanes, sideBySideLoop, type SideBySideLoop } from "../analysis/side-by-side-loop.js";
import { irValueTypes } from "../analysis/value-types.js";
import { irVal } from "../core/types.js";
import type { IrBinop, IrFunction, IrInstr, IrInstrForLoop, IrType, IrValueId } from "../nodes.js";
import { renameDirectOperands } from "./inline-small.js";
import { groupIterations, groupLoop, IterationCopy } from "./iteration-groups.js";

const V128 = irVal({ kind: "v128" });

const F64_LANES: Lanes = {
  element: irVal({ kind: "f64" }),
  count: 2,
  operators: new Map<string, IrBinop>([
    ["f64.add", "f64x2.add"],
    ["f64.sub", "f64x2.sub"],
    ["f64.mul", "f64x2.mul"],
    ["f64.div", "f64x2.div"],
  ]),
  splat: "f64x2.splat",
};

export function widenLoops(fn: IrFunction): IrFunction {
  let types: ReadonlyMap<IrValueId, IrType> | undefined;
  return groupIterations(fn, (loop, facts, fresh) => {
    const found = sideBySideLoop(loop, F64_LANES, facts, (types ??= irValueTypes(fn)));
    return found && widen(loop, found, F64_LANES, fresh);
  });
}

/** The loop over full groups. */
function widen(
  loop: IrInstrForLoop,
  { counter, wide }: SideBySideLoop,
  { count, operators, splat: op }: Lanes,
  fresh: () => IrValueId,
): IrInstrForLoop {
  // What is the same in all iterations, and the index of the first element.
  const first = new IterationCopy(counter, 0, fresh);
  const lanes = new Map<IrValueId, IrValueId>();

  const widened = (instr: IrInstr): IrInstr[] => {
    if (!wide.has(instr)) return first.of(instr);
    const splats: IrInstr[] = [];
    const lanesOf = (value: IrValueId): IrValueId => {
      if (!lanes.has(value)) {
        const rand = first.values.get(value) ?? value;
        const splat = fresh();
        splats.push({ kind: "unary", op, rand, result: splat, resultType: V128, site: instr.site });
        lanes.set(value, splat);
      }
      return lanes.get(value)!;
    };
    const inLanes = (): IrInstr => {
      if (instr.kind === "binary")
        return { ...instr, op: operators.get(instr.op)!, lhs: lanesOf(instr.lhs), rhs: lanesOf(instr.rhs) };
      // The lanes an element comes from are none of `first.values`, so the renaming leaves them as they are.
      return renameDirectOperands(
        instr.kind === "vec.set" ? { ...instr, newValue: lanesOf(instr.newValue) } : instr,
        first.values,
      );
    };
    const next = inLanes();
    if (instr.result === null) return [...splats, next];
    const result = fresh();
    lanes.set(instr.result, result);
    return [...splats, { ...next, result, resultType: V128 }];
  };
  const last = new IterationCopy(counter, count - 1, fresh);
  return groupLoop(loop, last, () => {
    // `sideBySideLoop` lets the body read from the test only what is the same in all iterations.
    for (const [value, copy] of last.values) first.values.set(value, copy);
    return loop.body.flatMap(widened);
  });
}
