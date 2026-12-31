// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { strongComponents } from "../../shared/contracts/strong-components.js";
import type { IrFunction, IrInstr, IrInstrClosureNew, IrValueId } from "../nodes.js";
import type { LocalFunction } from "./closure-uses.js";
import { orderCycle } from "./environment-cycle.js";

/** Only allocation moves. The declarations come from the unobservable entry
 * prefix. A consumer can keep its sibling's reference before the sibling's
 * metadata and binding are installed. Those operations keep their order. */
export function orderEnvironments(
  fn: IrFunction,
  locals: ReadonlyMap<IrValueId, LocalFunction>,
  targets: ReadonlyMap<IrInstrClosureNew, LocalFunction>,
  order: Map<IrInstr, number>,
): IrFunction {
  const entry = fn.blocks[0]!;
  const dependencies = new Map<LocalFunction, Set<LocalFunction>>();
  let forward = false;
  for (const member of locals.values()) {
    const source = targets.get(member.make)!;
    for (const { first } of member.edges) {
      const holder = targets.get(first);
      if (!holder || holder === source) continue;
      if (order.get(source.make)! > order.get(holder.make)!) forward = true;
      let needs = dependencies.get(holder);
      if (!needs) dependencies.set(holder, (needs = new Set()));
      needs.add(source);
    }
  }
  if (!forward) return fn;
  const nodes = new Set(targets.values());
  const compare = (a: LocalFunction, b: LocalFunction) => order.get(a.make)! - order.get(b.make)!;
  const original = [...nodes].sort(compare);
  // All original operands, including those contributed by other members
  // of a shared environment, must dominate the first movable allocation.
  const available = new Set(fn.params.map((p) => p.value));
  for (const i of entry.instrs) {
    if (i === original[0]!.make) break;
    if (i.result !== null) available.add(i.result);
  }
  for (const make of targets.keys()) if (make.captures.some((id) => !available.has(id))) return fn;
  // Dependencies outside a cycle are available before every member.
  const sequence = strongComponents(original, (n) => dependencies.get(n) ?? []).flatMap((group) =>
    orderCycle(group.sort(compare), dependencies),
  );
  if (sequence.every((node, i) => node === original[i])) return fn;
  const instrs: IrInstr[] = [];
  let cursor = 0;
  const emitted = new Set<IrInstr>();
  for (const i of entry.instrs) {
    if (i.kind !== "closure.new" || targets.get(i)?.make !== i) instrs.push(i);
    else
      while (!emitted.has(i)) {
        const make = sequence[cursor++]!.make;
        instrs.push(make);
        emitted.add(make);
      }
  }
  instrs.forEach((i, n) => order.set(i, n));
  return { ...fn, blocks: [{ ...entry, instrs }, ...fn.blocks.slice(1)] };
}
