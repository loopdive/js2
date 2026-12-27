// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9927) Copies the rows of a function's body into another function, in the place of a call. */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { InlinePredicateFold } from "../analysis/prepared-integer-contexts.js";
import { labelRangeOf, relabelled } from "../core/labels.js";
import type { IrFunction, IrInstr, IrSiteId, IrSlotDef, IrValueId } from "../core/nodes.js";
import type { IrUnitId } from "../identity.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { changeFunction } from "../packed/edits.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import { forkAllocInInstr } from "./alloc-discipline.js";

/** Preserve truthful source frames only where the removed call supplies one. */
function inlineSourceSite(
  site: IrSiteId | undefined,
  callSite: IrSiteId | undefined,
  ownerUnitId: IrUnitId,
): IrSiteId | undefined {
  const origin = site?.origin;
  if (!origin) return site;
  if (origin.kind === "source") {
    const callOrigin = callSite?.origin;
    if (callOrigin?.kind !== "source") return site;
    return {
      ...site,
      line: site.line!,
      column: site.column!,
      origin: {
        ...origin,
        inlinedAt: [...(origin.inlinedAt ?? []), callOrigin.point, ...(callOrigin.inlinedAt ?? [])],
      },
    };
  }
  return "ownerUnitId" in origin ? { origin: { ...origin, ownerUnitId } } : site;
}

/** Fresh inline allocations share the copied instruction's enriched site. */
function forkInlineAllocation(instr: IrInstr, registry: AllocSiteRegistry | undefined): IrInstr {
  if (!instr.site?.origin || !registry || instr.alloc === undefined) return forkAllocInInstr(instr, registry);
  const allocation = registry.resolve(instr.alloc);
  if (allocation === null) return instr;
  return { ...instr, alloc: registry.fresh(allocation.kind, allocation.type, instr.site) };
}

/** What a copy takes the place of. */
export interface CopiedCall {
  /** The values its parameters have. */
  readonly args: readonly number[];
  readonly site: IrSiteId | undefined;
  readonly fold: InlinePredicateFold | undefined;
}

/** Copies bodies into `into`, each with values, slots and labels of its own. */
export class BodyCopier {
  readonly #slots: IrSlotDef[];
  #labelRange: number;
  // Those of the body that is copied.
  #from!: PackedFunction;
  #call!: CopiedCall;
  /** The value of the copy for each value of the body. */
  #rename!: Int32Array;
  #slotOffset = 0;
  #labelOffset = 0;

  constructor(
    private readonly into: PackedFunction,
    private readonly registry: AllocSiteRegistry | undefined,
  ) {
    this.#slots = [...(into.fn.slots ?? [])];
    this.#labelRange = labelRangeOf(into.fn);
  }

  /** Puts a copy of `body`, which has one block, at the end of `out`. Answers the value it returns, if any. */
  copy(body: IrFunction, call: CopiedCall, out: BufferWriter): number | undefined {
    const from = (this.#from = readingOf(body));
    this.#call = call;
    this.#labelOffset = this.#labelRange;
    this.#labelRange += labelRangeOf(body);
    this.#addSlots(body);
    const rename = (this.#rename = new Int32Array(from.valueRange).fill(NONE));
    body.params.forEach(({ value }, index) => (rename[value] = call.args[index]!));
    for (const instr of from.inOrder()) {
      const result = from.result[instr]!;
      if (result !== NONE) rename[result] = this.into.newValue();
    }
    out.append(this.#copyBuffer(from.blockFirst[0]!));
    return from.blockUseCount[0] ? rename[from.operands[from.blockUses[0]!]!] : undefined;
  }

  /**
   * (#6921) Two copies must never share mutable state, so each gets slots of its own, behind those there are: the slots
   * keep their numbers. The dot keeps a copy from passing for a variable of the source (`slow-causes.ts`).
   */
  #addSlots({ name: owner, slots = [] }: IrFunction): void {
    this.#slotOffset = this.#slots.length;
    if (slots.length === 0) return;
    for (const { index, name, type, typeRef } of slots)
      this.#slots.push({ index: this.#slotOffset + index, name: `${owner}.${name}`, type, typeRef });
    changeFunction(this.into, { slots: this.#slots });
  }

  #copyBuffer(first: number): number {
    const out = new BufferWriter(this.into);
    for (let instr = first; instr !== NONE; instr = this.#from.next[instr]!) out.add(this.#copyInstruction(instr));
    return out.first;
  }

  #copyInstruction(instr: number): number {
    const from = this.#from;
    const { into } = this;
    const count = from.bufferCount[instr]!;
    const buffers = into.addBuffers(count);
    for (let index = 0; index < count; index++) {
      const first = this.#copyBuffer(from.firsts[from.buffers[instr]! + index]!);
      into.firsts[buffers + index] = first;
    }
    const source = from.sources[instr]!;
    const folded = this.#call.fold?.(source) ?? source;
    const moved = this.#relocated(folded);
    // The site and the allocation are no part of what the number tells, so it need not be worked out again.
    const part = moved === source && from.parts === into.parts ? from.part[instr]! : into.parts.numberOf(moved);
    const object = this.#withOwnSite(moved);
    into.parts.remember(object, part);
    const result = from.result[instr]!;
    const copy = into.addInstruction(
      part,
      result === NONE ? NONE : this.#rename[result]!,
      object.alloc ?? NONE,
      object,
    );
    into.buffers[copy] = buffers;
    into.bufferCount[copy] = count;
    // What a fold answers is a constant.
    if (folded !== source) return copy;
    const uses = from.uses[instr]!;
    const useCount = from.useCount[instr]!;
    for (let use = uses; use < uses + useCount; use++) into.addOperand(this.#rename[from.operands[use]!]!);
    into.useCount[copy] = useCount;
    return copy;
  }

  /** `instr` with the slot or the label of the copy. */
  #relocated(instr: IrInstr): IrInstr {
    return instr.kind === "slot.read" || instr.kind === "slot.write"
      ? { ...instr, slotIndex: instr.slotIndex + this.#slotOffset }
      : relabelled(instr, this.#labelOffset);
  }

  /** `instr` with the site and the allocation of the copy. */
  #withOwnSite(instr: IrInstr): IrInstr {
    const site = inlineSourceSite(instr.site, this.#call.site, this.into.fn.unitId);
    return forkInlineAllocation(site === instr.site ? instr : { ...instr, site }, this.registry);
  }
}
