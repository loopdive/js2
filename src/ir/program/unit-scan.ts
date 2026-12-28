// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10329) Prove a unit-stride loop over a fixed parameter. Only immutable
 * primitive string comparisons and scalar calculations may be duplicated. */
import { forEachInstrDeep, type IrInstr, type IrInstrForLoop, type IrValueId } from "../core/nodes.js";
import { asVal } from "../core/types.js";

/** The counter advances by one after each pass. The initializer has already
 * run. Check the starting position at run time before reading a unit. */
function scanHead(loop: IrInstrForLoop) {
  if (loop.params?.length || loop.cond.length !== 6 || loop.update.length !== 4) return;
  const [index, name, key, get, size, test] = loop.cond;
  if (
    index?.kind !== "slot.read" ||
    asVal(index.resultType!)?.kind !== "f64" ||
    name?.kind !== "string.const" ||
    name.value !== "length" ||
    key?.kind !== "box" ||
    key.value !== name.result ||
    get?.kind !== "dyn.member_get" ||
    get.key !== key.result ||
    size?.kind !== "dyn.to_number" ||
    size.value !== get.result ||
    test?.kind !== "binary" ||
    test.op !== "f64.lt" ||
    test.lhs !== index.result ||
    test.rhs !== size.result ||
    loop.condValue !== test.result
  )
    return;
  const [read, step, add, write] = loop.update;
  if (
    read?.kind !== "slot.read" ||
    read.slotIndex !== index.slotIndex ||
    step?.kind !== "const" ||
    step.value.kind !== "f64" ||
    step.value.value !== 1 ||
    add?.kind !== "binary" ||
    add.op !== "f64.add" ||
    add.lhs !== read.result ||
    add.rhs !== step.result ||
    write?.kind !== "slot.write" ||
    write.slotIndex !== index.slotIndex ||
    write.value !== add.result
  )
    return;
  return { receiver: get.recv, slot: index.slotIndex };
}
type Head = NonNullable<ReturnType<typeof scanHead>>;

/** Prove every eliminated value is used solely by a strict indexed comparison.
 * Leave calls, captured state, other reads, and writes to the index on the ordinary path. */
function comparisons(body: readonly IrInstr[], head: Head, uses: ReadonlyMap<IrValueId, number>) {
  const skip = new Set<IrInstr>();
  const units = new Map<IrInstr, number>();
  const instructions: IrInstr[] = [];
  for (const root of body) forEachInstrDeep(root, (i) => instructions.push(i));
  // Limit code growth from keeping the generic loop and two versions.
  if (instructions.length > 64) return;
  // An index or element read outside this body could refer to a previous value.
  const local = new Map(instructions.map((i) => [i.result, i]));
  const single = (value: IrValueId) => (uses.get(value) === 1 ? local.get(value) : undefined);
  for (const i of instructions) {
    if (i.kind !== "dyn.eq") continue;
    if (i.loose) return;
    const lhs = single(i.lhs),
      rhs = single(i.rhs);
    const [get, box] = lhs?.kind === "dyn.member_get" ? [lhs, rhs] : [rhs, lhs];
    if (get?.kind !== "dyn.member_get" || get.recv !== head.receiver || box?.kind !== "box") return;
    const literal = single(box.value),
      key = single(get.key);
    if (literal?.kind !== "string.const" || literal.message || literal.value.length !== 1 || key?.kind !== "box")
      return;
    const index = single(key.value);
    if (index?.kind !== "slot.read" || index.slotIndex !== head.slot) return;
    for (const part of [literal, box, index, key, get]) skip.add(part);
    units.set(i, literal.value.charCodeAt(0));
  }
  if (!units.size) return;
  for (const i of instructions) {
    if (skip.has(i) || units.has(i)) continue;
    if (i.alloc !== undefined || (i.resultType && !["f64", "i32"].includes(asVal(i.resultType)?.kind ?? ""))) return;
    switch (i.kind) {
      case "slot.write":
        // Only store the numeric results copied above. A value from outside
        // the loop could require a dynamic slot conversion on this write.
        if (i.slotIndex === head.slot || !local.has(i.value)) return;
        break;
      case "slot.read":
      case "binary":
      case "unary":
      case "const":
      case "if":
      case "if.stmt":
      case "early.return":
        break;
      default:
        return;
    }
  }
  return { skip, units };
}

export function unitScan(
  loop: IrInstrForLoop,
  parameters: ReadonlySet<IrValueId>,
  uses: ReadonlyMap<IrValueId, number>,
) {
  const head = scanHead(loop);
  if (!head || !parameters.has(head.receiver)) return;
  // No instruction in a copied body may refer back to the original condition.
  if (loop.cond.some((i) => uses.get(i.result!) !== 1)) return;
  const matches = comparisons(loop.body, head, uses);
  if (matches) return { ...head, ...matches };
}
export type UnitScan = NonNullable<ReturnType<typeof unitScan>>;
