// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9659) Puts a check in front of a loop, and a copy of the loop behind each of its answers. */
import { type AllocSiteRegistry, forkAllocInInstr } from "../analysis/alloc-registry.js";
import { LabelRanges, LoopCopy, OwnSlots, type CopyLabels, withoutInstructions } from "../analysis/loop-copies.js";
import type { IrLoop } from "../analysis/slot-ssa.js";
import type { StringFill } from "../analysis/string-fill.js";
import type { UnprovenBounds } from "../analysis/unproven-bounds.js";
import { labelOf } from "../core/labels.js";
import {
  flatMapArray,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrSlotDef,
} from "../core/nodes.js";
import { readSlot, statementIf, writeSlot } from "../core/statements.js";
import type { EmitCheck } from "./bound-checks.js";
import { fillString } from "./fill-string.js";
import { renameInstrOperands } from "./inline-small.js";
import { F64, NewValues } from "./new-values.js";
import { rewriteBuffer } from "./rewriting.js";

/** A loop that a check may serve. */
export interface UnprovenLoop {
  readonly loop: IrLoop;
  readonly unproven: UnprovenBounds;
  /** What the checked copy keeps in slots of its own, each with whether it hands it back. */
  readonly variables: ReadonlyMap<number, boolean>;
  /** The labels that the loop sets. */
  readonly labels: ReadonlySet<IrLabelId>;
}

export interface CheckedLoop extends UnprovenLoop {
  readonly check: EmitCheck;
  readonly fill?: StringFill;
  /** The loops for which the check asks what {@link IrInstrForLoop.isChecked} says. */
  readonly checked?: ReadonlySet<IrInstr>;
}

/** `fn` with each of `loops` in two copies. Without `allocations` it is only good for a look at its ranges. */
export function withChecks(fn: IrFunction, loops: readonly CheckedLoop[], allocations?: AllocSiteRegistry): IrFunction {
  const values = new NewValues(fn.valueCount);
  const slots = [...fn.slots!];
  const labels = new LabelRanges(fn);
  const copies = new Map<IrInstr, readonly IrInstr[]>();
  for (const checked of loops) {
    const second = new SecondCopy(labels.next(), values, checked.labels, allocations);
    copies.set(checked.loop, inTwoCopies(checked, second, slots, values));
  }
  const replaced = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => copies.get(instr) ?? mapNestedBuffers(instr, replaced));
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = replaced(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return { ...fn, blocks, slots, valueCount: values.valueCount };
}

/** The check, and the copies behind it. The first one keeps the values of the loop. */
function inTwoCopies(
  {
    loop,
    unproven: { bounds, computations, counters, isSearch },
    variables,
    labels,
    check,
    fill,
    checked,
  }: CheckedLoop,
  second: SecondCopy,
  slots: IrSlotDef[],
  values: NewValues,
): readonly IrInstr[] {
  const kept = withoutInstructions(loop, new Set(computations));
  const out = [...computations];
  const started = (isSearch ? [...counters.keys()] : []).map((slot) => [slot, values.next()] as const);
  for (const [slot, value] of started) out.push({ ...readSlot(slot, value), site: loop.site });
  const { cond, replaced } = check([...bounds, ...started.map(([, value]) => value)], loop, values, out);
  const own = new OwnSlots(slots, "checked", () => values.next(), loop);
  for (const [slot, isHandedBack] of variables) own.add(slot, F64, isHandedBack);
  const begun = started.map(([slot, value]) => ({ ...writeSlot(slot, replaced.get(value)!), site: loop.site }));
  const run = (body: IrInstr) => onOwnSlots([...begun, renameInstrOperands(body, replaced)], own, labels);
  const first = fill ? fillString(fill, loop, bounds[0]!, values, run) : run(checked ? marked(kept, checked) : kept);
  out.push({ ...statementIf(cond, first, second.of(kept)), site: loop.site });
  return out;
}

/** `instr` with a mark at each `for` loop of `checked`: only those are counted by the passes behind. */
function marked(instr: IrInstr, checked: ReadonlySet<IrInstr>): IrInstr {
  const next = mapNestedBuffers(instr, (buffer) => mapArray(buffer, (nested) => marked(nested, checked)));
  return next.kind === "for.loop" && checked.has(instr) ? { ...next, isChecked: true } : next;
}

/** `copy` on `own`, which hands its values back at each end of the loop. `labels` are the ones that the loop sets. */
const onOwnSlots = (copy: readonly IrInstr[], own: OwnSlots, labels: ReadonlySet<IrLabelId>): readonly IrInstr[] => [
  ...own.taken(),
  ...rewriteBuffer(copy, (instr, rewritten) => {
    if (instr.kind === "br.label" && !labels.has(instr.label)) rewritten.push(...own.handedBack());
    const isAccess = instr.kind === "slot.read" || instr.kind === "slot.write";
    rewritten.push(isAccess ? { ...instr, slotIndex: own.of(instr.slotIndex) } : instr);
  }),
  ...own.handedBack(),
];

/** The loop once more. A jump out of it still finds its target. */
class SecondCopy extends LoopCopy {
  constructor(
    labels: CopyLabels,
    values: NewValues,
    private readonly own: ReadonlySet<IrLabelId>,
    private readonly allocations: AllocSiteRegistry | undefined,
  ) {
    super(labels, () => values.next());
  }

  of(loop: IrInstr): IrInstr[] {
    return this.copied(loop);
  }

  protected copied(instr: IrInstr): IrInstr[] {
    return [forkAllocInInstr(this.renamed(instr), this.allocations)];
  }

  protected override withOwnLabel(instr: IrInstr): IrInstr {
    const label = labelOf(instr);
    return label !== undefined && this.own.has(label) ? super.withOwnLabel(instr) : instr;
  }
}
