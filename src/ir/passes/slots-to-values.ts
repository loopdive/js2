// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9053) Turns number slots into values: ADR-0023, decision A, step 2.
 *
 * The SSA view says which definition a read sees. Where that is one write, the read becomes the written value. Where it
 * is the merge at the head of a loop, the loop gets a parameter:
 *
 *     s = 0; for (; s < 9; ) s = s + 2;   →   for (p = 0; p < 9; next p = p + 2) {}
 *
 * Where it is the join behind an `if` without a result, that `if` gets one (#9191):
 *
 *     if (c) s = 1;   →   j = c ? 1 : s;
 *
 * A slot goes as a whole or stays as a whole. It stays where a read sees any other join, a definition that the view
 * gives up, or no write at all. An `if` has one result, so of the slots that one joins, the first one goes (also
 * if both of its arms turn out to leave the same value in it).
 */
import { stateSlotsOf } from "../analysis/effects.js";
import { slotSsaOf, unguarded, type IrLoop, type SlotDef, type SlotMerge, type SlotSsa } from "../analysis/slot-ssa.js";
import { irValueTypes } from "../analysis/value-types.js";
import {
  asValueId,
  type IrFunction,
  type IrInstr,
  type IrInstrIfStmt,
  type IrInstrLoopParam,
  type IrValueId,
} from "../core/nodes.js";
import { asVal, irTypeEquals, isNumberVal, type IrType } from "../core/types.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import {
  addBufferInFront,
  appendTo,
  changeFunction,
  changeInstruction,
  dropInstruction,
  renameOperands,
  rewriteInstructions,
} from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { NUMBER_UNBOX } from "../packed/operations.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { headOf } from "../packed/unpack-function.js";

/**
 * An i64 that sees a merge keeps its slot. It is the index beside an f64 variable, and as a value each step of it lives
 * to the end of the pass: with that, the solver of navier-stokes takes 1.16 times as long in V8 (#9445).
 */
export function slotsToValues(fn: IrFunction): IrFunction {
  return withoutSlots(fn, ({ merges, type }) => merges.size === 0 || asVal(type!)?.kind !== "i64");
}

/** Leaves the slots whose reads see a merge, such as the counter of a loop. */
export function plainSlotsToValues(fn: IrFunction, includeCarriers = false): IrFunction {
  return withoutSlots(fn, ({ merges }) => merges.size === 0, includeCarriers);
}

/** (#10474) Expose a freshly scalarized field to number forwarding when its reads see individual writes.
 * A merge still needs its slot. Restrict this extra step to the fields introduced by scalar replacement. */
export function numberFieldsToValues(fn: IrFunction, first: number): IrFunction {
  if ((fn.slots?.length ?? 0) <= first) return fn;
  const packed = readingOf(fn);
  const numbers = new Set<number>();
  for (const i of packed.inOrder()) {
    if (packed.operationOf(i) === NUMBER_UNBOX) numbers.add(packed.operandOf(i, 0));
  }
  if (!numbers.size) return fn;
  return withoutSlots(
    fn,
    ({ merges, reads }) => merges.size === 0 && reads.some((read) => numbers.has(read)),
    true,
    first,
  );
}

function withoutSlots(
  fn: IrFunction,
  takes: (slot: SlotCandidate) => boolean,
  includeCarriers = false,
  first = 0,
): IrFunction {
  const candidates = slotCandidates(fn, includeCarriers, first);
  const ssa = candidates.size > 0 ? slotSsaOf(fn) : undefined;
  if (!ssa) return fn;
  const taken = new Set<IrInstr>();
  for (const [index, slot] of candidates) {
    const branches = slot.seesValuesOnly(ssa) && takes(slot) ? slot.branches() : undefined;
    if (!branches || branches.some((branch) => taken.has(branch))) candidates.delete(index);
    else for (const branch of branches) taken.add(branch);
  }
  if (candidates.size === 0) return fn;
  return onPacked(fn, (packed) => {
    new SlotRewrite(packed, candidates, ssa).apply();
    return true;
  });
}

/** Eligible slots of `fn` that nothing but `slot.read` and `slot.write` uses. */
function slotCandidates(fn: IrFunction, includeCarriers: boolean, first: number): Map<number, SlotCandidate> {
  const found = new Map<number, SlotCandidate>();
  const slots = fn.slots ?? [];
  for (const { index, name, type, typeRef, stringBuilder } of slots) {
    if (index < first || stringBuilder) continue;
    if (isNumberVal(type) || (includeCarriers && type.kind === "externref" && !typeRef))
      found.set(index, new SlotCandidate(name));
  }
  if (found.size === 0) return found;
  for (const { stringBuilder } of slots) if (stringBuilder?.presize) found.delete(stringBuilder.presize.boundSlot);
  const types = irValueTypes(fn);
  const packed = readingOf(fn);
  for (const place of packed.inOrder()) {
    const instr = packed.sources[place]!;
    if (instr.kind === "slot.read") found.get(instr.slotIndex)?.addRead(instr.result!, instr.resultType!);
    else if (instr.kind === "slot.write") found.get(instr.slotIndex)?.addType(types.get(instr.value)!);
    else for (const index of stateSlotsOf(instr)) found.delete(index);
  }
  return found;
}

class SlotCandidate {
  readonly reads: IrValueId[] = [];
  /** The merges that its reads see, directly or through another one. */
  readonly merges = new Set<SlotMerge>();
  type: IrType | undefined;
  private hasOneType = true;

  constructor(readonly name: string) {}

  addRead(result: IrValueId, type: IrType): void {
    this.reads.push(result);
    this.addType(type);
  }

  /** An i32 slot may hold a boolean at one place and an integer at another one. */
  addType(type: IrType): void {
    this.type ??= type;
    if (!irTypeEquals(this.type, type)) this.hasOneType = false;
  }

  /** Whether instructions can give all that its reads see. */
  seesValuesOnly({ reaching }: SlotSsa): boolean {
    if (!this.hasOneType) return false;
    const seen = this.reads.map((read) => reaching.get(read)!);
    for (const def of seen) {
      const value = unguarded(def);
      if (value.kind === "write") continue;
      if (value.kind !== "merge" || !(value.loop || value.branch?.kind === "if.stmt")) return false;
      if (this.merges.has(value)) continue;
      this.merges.add(value);
      seen.push(...value.inputs);
    }
    return true;
  }

  /** The `if`s that its reads see the join of. */
  branches(): IrInstr[] {
    return [...this.merges].flatMap(({ branch }) => branch ?? []);
  }
}

/** A parameter to be, with the merge that it takes the place of. */
interface Parameter {
  readonly param: IrInstrLoopParam;
  readonly merge: SlotMerge;
}

class SlotRewrite {
  /** What a merge stands for that has one value only, because no pass of its loop changes the slot. */
  private readonly single = new Map<SlotMerge, IrValueId | SlotMerge>();
  /** What each read that a copy stores stands for. */
  private readonly sources = new Map<IrValueId, IrValueId | SlotMerge>();
  /** The parameter or the result that a merge becomes. */
  private readonly valueOfMerge = new Map<SlotMerge, IrValueId>();
  private readonly paramsOf = new Map<IrLoop, Parameter[]>();
  private readonly joinOf = new Map<IrInstr, { readonly merge: SlotMerge; readonly resultType: IrType }>();
  /** The value that each read of a slot becomes. */
  private readonly rename = new Map<IrValueId, IrValueId>();
  private readonly reads: ReadonlySet<IrValueId>;

  constructor(
    private readonly packed: PackedFunction,
    private readonly slots: ReadonlyMap<number, SlotCandidate>,
    private readonly ssa: SlotSsa,
  ) {
    this.reads = new Set([...slots.values()].flatMap(({ reads }) => reads));
    this.findSingleValues();
    for (const { merges, name, type } of slots.values())
      for (const merge of merges) if (!this.single.has(merge)) this.addValue(merge, name, type!);
    for (const read of this.reads) this.rename.set(read, this.valueOf(ssa.reaching.get(read)!));
  }

  apply(): void {
    const { packed, rename } = this;
    rewriteInstructions(packed, (instr, out) => this.rewrite(instr, out));
    for (let block = 0; block < packed.blockCount; block++)
      renameOperands(packed, packed.blockUses[block]!, packed.blockUseCount[block]!, rename);
    if (this.slots.size === packed.fn.slots!.length) changeFunction(packed, { slots: undefined });
  }

  private findSingleValues(): void {
    const merges = [...this.slots.values()].flatMap((slot) => [...slot.merges]);
    // One that has a single value may leave the next one with a single value.
    for (let found = true; found; ) {
      found = false;
      for (const merge of merges) {
        if (this.single.has(merge)) continue;
        const others = new Set(merge.inputs.map((input) => this.originOf(input)));
        others.delete(merge);
        if (others.size !== 1) continue;
        this.single.set(merge, [...others][0]!);
        found = true;
      }
    }
  }

  /** The value or the merge that `def` has its number from. */
  private originOf(def: SlotDef): IrValueId | SlotMerge {
    let origin = this.sourceOf(def);
    while (typeof origin !== "number") {
      const single = this.single.get(origin);
      if (single === undefined) break;
      origin = single;
    }
    return origin;
  }

  /** What `def` stands for behind any number of copies from slot to slot. */
  private sourceOf(def: SlotDef): IrValueId | SlotMerge {
    const copies: IrValueId[] = [];
    let source: IrValueId | SlotMerge | undefined;
    for (let next = unguarded(def); source === undefined; ) {
      if (next.kind !== "write") {
        source = next as SlotMerge;
        break;
      }
      const { value } = next.write;
      source = this.reads.has(value) ? this.sources.get(value) : value;
      if (source !== undefined) break;
      copies.push(value);
      next = unguarded(this.ssa.reaching.get(value)!);
    }
    for (const copy of copies) this.sources.set(copy, source!);
    return source!;
  }

  private valueOf(def: SlotDef): IrValueId {
    const origin = this.originOf(def);
    return typeof origin === "number" ? origin : this.valueOfMerge.get(origin)!;
  }

  private addValue(merge: SlotMerge, name: string, resultType: IrType): void {
    const result = asValueId(this.packed.newValue());
    this.valueOfMerge.set(merge, result);
    const { loop, branch } = merge;
    if (!loop) {
      this.joinOf.set(branch!, { merge, resultType });
      return;
    }
    const params = this.paramsOf.get(loop) ?? [];
    this.paramsOf.set(loop, params);
    params.push({ param: { kind: "loop.param", name, result, resultType, site: loop.site }, merge });
  }

  private rewrite(instr: number, out: BufferWriter): void {
    const { packed } = this;
    const source = packed.sources[instr]!;
    if ((source.kind === "slot.read" || source.kind === "slot.write") && this.slots.has(source.slotIndex)) {
      dropInstruction(packed, instr, undefined);
      return;
    }
    renameOperands(packed, packed.uses[instr]!, packed.useCount[instr]!, this.rename);
    out.add(instr);
    const join = this.joinOf.get(source);
    if (join) this.addResult(instr, join.merge, join.resultType);
    const params = this.paramsOf.get(source as IrLoop);
    if (params) this.addParameters(instr, params);
  }

  private addResult(instr: number, merge: SlotMerge, resultType: IrType): void {
    const branch = headOf(this.packed, instr) as IrInstrIfStmt;
    const [thenValue, elseValue] = merge.inputs.map((input) => this.valueOf(input)) as [IrValueId, IrValueId];
    const result = this.valueOfMerge.get(merge)!;
    changeInstruction(this.packed, instr, { ...branch, kind: "if", thenValue, elseValue, result, resultType });
  }

  private addParameters(instr: number, params: readonly Parameter[]): void {
    const { packed } = this;
    const loop = headOf(packed, instr) as IrLoop;
    const carried = (input: 0 | 1): IrValueId[] => params.map(({ merge }) => this.valueOf(merge.inputs[input]!));
    if (!loop.params) addBufferInFront(packed, instr);
    changeInstruction(packed, instr, {
      ...loop,
      params: loop.params ?? [],
      inits: [...(loop.inits ?? []), ...carried(0)],
      nexts: [...(loop.nexts ?? []), ...carried(1)],
    });
    appendTo(
      packed,
      packed.buffers[instr]!,
      params.map(({ param }) => param),
    );
  }
}
