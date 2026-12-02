// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// SSA view over slots (#7683, ADR-0023 decision A, step 1).
//
// Loop-carried state lives in mutable slots, so the IR itself has no value to
// ask "what does this read see?". This analysis answers it without changing
// the IR: for each `slot.read` it gives the reaching definition, which is one
// `slot.write`, the function-entry default, or a merge at a loop header or
// after a branch. A merge is the phi the IR does not materialize.
//
// Precision is given up in one place only. `forof.*`, `try` and `switch` are
// not modelled: every slot written inside one (including the slots the
// instruction itself maintains) reads as `unknown` from there on. An unknown
// is never a guess, so a consumer that needs a fact simply does not get one.

import {
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrSlotWrite,
  type IrInstrWhileLoop,
  type IrLabelId,
  type IrValueId,
} from "../nodes.js";

export type IrLoop = IrInstrWhileLoop | IrInstrForLoop;

export type SlotDef =
  | { readonly kind: "entry" }
  | { readonly kind: "unknown" }
  | { readonly kind: "write"; readonly write: IrInstrSlotWrite }
  /** `loop` is set for a loop-header merge and absent for a join after a branch. */
  | { readonly kind: "merge"; readonly loop?: IrLoop; readonly inputs: readonly SlotDef[] };

export interface SlotSsa {
  /** Reaching definition of a `slot.read`, keyed by the read's result value. */
  readonly reaching: ReadonlyMap<IrValueId, SlotDef>;
}

const ENTRY: SlotDef = { kind: "entry" };
const UNKNOWN: SlotDef = { kind: "unknown" };

/** One definition per slot; `null` is unreachable code. */
type State = SlotDef[] | null;

interface Exits {
  readonly break: State[];
  readonly continue: State[];
}

/**
 * The SSA view of `fn`, or `undefined` when the function keeps slot state the
 * walk cannot see: several blocks, a suspension plan, or `raw.wasm` (which may
 * address locals by index).
 */
export function slotSsaOf(fn: IrFunction): SlotSsa | undefined {
  const slotCount = fn.slots?.length ?? 0;
  if (fn.blocks.length !== 1 || fn.asyncPlan || fn.asyncRuntime || fn.generatorBufferSlot !== undefined) {
    return undefined;
  }
  const body = fn.blocks[0]!.instrs;
  if (body.some((instr) => containsRawWasm(instr))) return undefined;

  const reaching = new Map<IrValueId, SlotDef>();
  const exits = new Map<IrLabelId, Exits>();
  const exitsOf = (label: IrLabelId): Exits => {
    let entry = exits.get(label);
    if (!entry) exits.set(label, (entry = { break: [], continue: [] }));
    return entry;
  };
  const takeExits = (label: IrLabelId | undefined, mode: keyof Exits): State[] => {
    if (label === undefined) return [];
    const states = exits.get(label)?.[mode] ?? [];
    if (mode === "break") exits.delete(label);
    return states;
  };

  /** Walks `buffer` from `state` and returns the state after it. `opaque` freezes writes. */
  const walk = (buffer: readonly IrInstr[], state: State, opaque: boolean): State => {
    for (const instr of buffer) {
      switch (instr.kind) {
        case "slot.read":
          reaching.set(instr.result!, state ? state[instr.slotIndex]! : UNKNOWN);
          break;
        case "slot.write":
          if (state && !opaque) state[instr.slotIndex] = { kind: "write", write: instr };
          break;
        case "br.label":
          exitsOf(instr.label)[instr.mode].push(state ? [...state] : null);
          if (!opaque) state = null;
          break;
        case "early.return":
        case "throw":
          if (!opaque) state = null;
          break;
        case "if":
        case "if.stmt":
          if (opaque) walkOpaque(instr, state);
          else state = join([walk(instr.then, fork(state), false), walk(instr.else, fork(state), false)]);
          break;
        case "labeled.block":
          if (opaque) walkOpaque(instr, state);
          else state = join([walk(instr.body, state, false), ...takeExits(instr.label, "break")]);
          break;
        case "while.loop":
        case "for.loop":
          if (opaque) walkOpaque(instr, state);
          else state = walkLoop(instr, state);
          break;
        default:
          if (carriesBuffers(instr)) state = walkOpaque(instr, state);
      }
    }
    return state;
  };

  const walkLoop = (loop: IrLoop, before: State): State => {
    const header = before ? [...before] : unknownState(slotCount);
    const merges = new Map<number, SlotDef[]>();
    for (const slot of slotsWrittenIn(loop)) {
      const inputs = [header[slot]!];
      merges.set(slot, inputs);
      header[slot] = { kind: "merge", loop, inputs };
    }
    const postTest = loop.kind === "while.loop" && loop.postCond === true;
    let afterCond: State;
    let back: State;
    if (postTest) {
      const afterBody = join([walk(loop.body, header, false), ...takeExits(loop.loopLabel, "continue")]);
      afterCond = back = walk(loop.cond, afterBody, false);
    } else {
      afterCond = walk(loop.cond, header, false);
      const afterBody = join([walk(loop.body, fork(afterCond), false), ...takeExits(loop.loopLabel, "continue")]);
      back = loop.kind === "for.loop" ? walk(loop.update, afterBody, false) : afterBody;
    }
    if (back) for (const [slot, inputs] of merges) inputs.push(back[slot]!);
    const after = join([afterCond, ...takeExits(loop.loopLabel, "break")]);
    return before ? after : null;
  };

  /** An unmodelled instruction: what it writes becomes unknown, its reads are still recorded. */
  const walkOpaque = (instr: IrInstr, state: State): State => {
    const inside = state ? [...state] : unknownState(slotCount);
    for (const slot of slotsWrittenIn(instr)) inside[slot] = UNKNOWN;
    forEachNestedBuffer(instr, (buffer) => void walk(buffer, [...inside], true));
    if (instr.kind === "switch") exits.delete(instr.breakLabel);
    return state ? inside : null;
  };

  walk(body, new Array<SlotDef>(slotCount).fill(ENTRY), false);
  return { reaching };
}

function unknownState(slotCount: number): SlotDef[] {
  return new Array<SlotDef>(slotCount).fill(UNKNOWN);
}

function fork(state: State): State {
  return state ? [...state] : null;
}

/** The state where every reachable input may have been taken. */
function join(states: readonly State[]): State {
  const live = states.filter((state): state is SlotDef[] => state !== null);
  if (live.length === 0) return null;
  const first = live[0]!;
  return first.map((def, slot) => {
    const inputs = live.map((state) => state[slot]!);
    return inputs.every((input) => input === def) ? def : { kind: "merge", inputs };
  });
}

function carriesBuffers(instr: IrInstr): boolean {
  let found = false;
  forEachNestedBuffer(instr, () => {
    found = true;
  });
  return found;
}

function containsRawWasm(instr: IrInstr): boolean {
  let found = false;
  forEachInstrDeep(instr, (nested) => {
    found ||= nested.kind === "raw.wasm";
  });
  return found;
}

/** Every slot `instr` may write, through a `slot.write` or through a slot the instruction maintains itself. */
function slotsWrittenIn(instr: IrInstr): Set<number> {
  const slots = new Set<number>();
  forEachInstrDeep(instr, (nested) => {
    for (const slot of slotsMaintainedBy(nested)) slots.add(slot);
  });
  return slots;
}

/** The slots a single instruction writes without a nested `slot.write`. */
export function slotsMaintainedBy(instr: IrInstr): readonly number[] {
  switch (instr.kind) {
    case "slot.write":
      return [instr.slotIndex];
    case "forof.vec":
      return [instr.counterSlot, instr.lengthSlot, instr.vecSlot, instr.dataSlot, instr.elementSlot];
    case "forof.iter":
      return [instr.iterSlot, instr.resultSlot, instr.elementSlot];
    case "forof.string":
      return [instr.counterSlot, instr.lengthSlot, instr.strSlot, instr.elementSlot];
    case "try":
      return instr.catchClause && instr.catchClause.payloadSlot >= 0 ? [instr.catchClause.payloadSlot] : [];
    case "switch":
      return [instr.discSlot];
    default:
      return [];
  }
}
