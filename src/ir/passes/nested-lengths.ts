// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10460) In a length version the intermediate text of
 * x && (part = render(x)) && append(part) can itself be just a length.
 * The false arm contributes zero. Only the original true arm calls render. */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { slotAccesses } from "../analysis/number-homes.js";
import { readingOf } from "../packed/reading.js";
import { useCountsOf } from "../analysis/function-uses.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { intrinsicInput, isDirectUnitCall } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrIf, IrValueId } from "../nodes.js";
import { booleanOf } from "../program/dynamic-value-types.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { lengthCall, type LengthOf } from "./length-choice.js";
import { F64, NewValues } from "./new-values.js";
import { rewriteBlocks } from "./rewriting.js";

function assignedCall(choice: IrInstrIf, defs: IrDefinitions, uses: Uint32Array) {
  if (
    choice.else.length ||
    choice.alloc !== undefined ||
    intrinsicInput(defs.get(choice.cond), "js.value.to_boolean") !== choice.elseValue
  )
    return;
  const [call, stored, write, answer] = choice.then.slice(-4);
  if (
    !isDirectUnitCall(call) ||
    call.resultType?.kind !== "string" ||
    call.result === null ||
    stored?.kind !== "coerce.to_externref" ||
    stored.value !== call.result ||
    write?.kind !== "slot.write" ||
    write.value !== stored.result ||
    answer?.kind !== "coerce.to_externref" ||
    answer.value !== call.result ||
    answer.result !== choice.thenValue ||
    uses[call.result] !== 2 ||
    uses[stored.result!] !== 1 ||
    uses[answer.result!] !== 1 ||
    uses[choice.result!] !== 1 ||
    stored.alloc !== undefined ||
    answer.alloc !== undefined ||
    write.alloc !== undefined
  )
    return;
  return { call, write };
}

/** The assignment is nested. Other writes are allowed only outside the whole
 * short circuit. Count positions, since the same instruction can occur twice. */
function soleReads(fn: IrFunction, defs: IrDefinitions) {
  const { slots, reads, writes } = slotAccesses(readingOf(fn));
  const nested = new Map<number, number>();
  for (const { slot } of writes) nested.set(slot, (nested.get(slot) ?? 0) + 1);
  for (const i of fn.blocks[0]!.instrs)
    if (i.kind === "slot.write") nested.set(i.slotIndex, nested.get(i.slotIndex)! - 1);
  const only = new Map<number, IrInstr | undefined>();
  for (const [value, slot] of reads) {
    if (slots.has(slot) && nested.get(slot) === 1)
      only.set(slot, only.has(slot) ? undefined : defs.get(value as IrValueId));
  }
  return only;
}

function appendUse(body: readonly IrInstr[], read: IrInstr | undefined, uses: Uint32Array) {
  if (!read) return;
  const at = body.indexOf(read);
  if (at < 0) return;
  const [test, cast, len, add] = body.slice(at + 1, at + 5);
  if (
    !test ||
    intrinsicInput(test, "js.value.is_string") !== read.result ||
    cast?.kind !== "if" ||
    cast.cond !== test.result ||
    cast.then.length !== 1 ||
    cast.else.length !== 1 ||
    intrinsicInput(cast.then[0], "js.value.as_string") !== read.result ||
    cast.thenValue !== cast.then[0]!.result ||
    cast.else[0]?.kind !== "string.const" ||
    cast.elseValue !== cast.else[0].result ||
    len?.kind !== "string.len" ||
    len.provider ||
    len.inputEncoding ||
    len.value !== cast.result ||
    add?.kind !== "binary" ||
    add.op !== "f64.add" ||
    add.rhs !== len.result ||
    uses[read.result!] !== 2 ||
    uses[test.result!] !== 1 ||
    uses[cast.result!] !== 1 ||
    uses[len.result!] !== 1 ||
    uses[cast.thenValue] !== 1 ||
    uses[cast.elseValue] !== 1
  )
    return;
  return { at, add };
}

export function nestedLengths(fn: IrFunction, version: LengthOf, registry: AllocSiteRegistry) {
  const defs = definitionsOf(fn);
  const uses = useCountsOf(fn);
  const fresh = new NewValues(fn.valueCount);
  let reads: ReturnType<typeof soleReads> | undefined;
  function project(i: IrInstr, out: IrInstr[]) {
    if (i.kind !== "if.stmt") return;
    const test = out.at(-1),
      choice = out.at(-2);
    if (
      !test ||
      choice?.kind !== "if" ||
      intrinsicInput(test, "js.value.to_boolean") !== choice.result ||
      test.result !== i.cond ||
      uses[i.cond] !== 1 ||
      test.alloc !== undefined
    )
      return;
    const assigned = assignedCall(choice, defs, uses);
    if (!assigned) return;
    reads ??= soleReads(fn, defs);
    const use = appendUse(i.then, reads.get(assigned.write.slotIndex), uses);
    if (!use) return;
    const { call } = assigned;
    const target = version(call.target.binding.unitId)?.();
    if (!target) return;
    retireAllocsIn(call, registry);
    const { at, add } = use;
    for (const removed of i.then.slice(at, at + 4)) retireAllocsIn(removed, registry);
    out.length -= 2;
    const zero = fresh.constantNumber(0, choice, out);
    const size = choice.result!;
    const then = choice.then.slice(0, -4);
    then.push(lengthCall(call, target, call.result!));
    out.push(
      { ...choice, then, thenValue: call.result!, elseValue: zero, resultType: F64 },
      booleanOf("f64.ne", size, zero, i.cond),
      { ...i, then: [...i.then.slice(0, at), { ...add, rhs: size }, ...i.then.slice(at + 5)] },
    );
    return true;
  }
  const blocks = rewriteBlocks(fn, (i, out) => {
    if (!project(i, out)) out.push(i);
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: fresh.valueCount };
}
