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
// instruction keeps its own state in) reads as `unknown` inside it and after
// it. An unknown is never a guess, so a consumer that needs a fact simply
// does not get one.

import {
  forEachInstrDeep,
  type IrBlock,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrSlotWrite,
  type IrInstrWhileLoop,
  type IrLabelId,
  type IrValueId,
} from "../core/nodes.js";
import { blockSuccessors } from "./dominance.js";
import { effectsOf } from "./effects.js";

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
 * walk cannot see: a suspension plan, or an instruction that touches slots it
 * does not name (`raw.wasm`, generator ops). The default models one block.
 * CFG consumers must handle merge cycles that are independent of structured loops.
 */
export function slotSsaOf(fn: IrFunction, options?: { readonly cfg?: boolean }): SlotSsa | undefined {
  const entry = fn.blocks[0];
  const cfg = options?.cfg && fn.blocks.length > 1;
  if (!entry || (!cfg && fn.blocks.length !== 1) || fn.asyncPlan) return undefined;
  if (cfg && (fn.funcKind === "async" || fn.funcKind === "generator")) return undefined;
  const effects = new Map<IrInstr, ReturnType<typeof effectsOf>>();
  if (fn.blocks.some(({ instrs }) => instrs.some((instr) => effectsOf(instr, effects).allSlots))) return undefined;

  const slotCount = fn.slots?.length ?? 0;
  const unknownState = (): SlotDef[] => new Array<SlotDef>(slotCount).fill(UNKNOWN);
  const reaching = new Map<IrValueId, SlotDef>();
  const exits = new Map<IrLabelId, Exits>();
  const exitsOf = (label: IrLabelId): Exits => {
    let entry = exits.get(label);
    if (!entry) exits.set(label, (entry = { break: [], continue: [] }));
    return entry;
  };
  const exitsTo = (label: IrLabelId | undefined, mode: keyof Exits): State[] =>
    label === undefined ? [] : (exits.get(label)?.[mode] ?? []);

  /** Walks `buffer` from `state`, which it owns, and returns the state after it. */
  const walk = (buffer: readonly IrInstr[], state: State): State => {
    for (const instr of buffer) {
      switch (instr.kind) {
        case "slot.read":
          reaching.set(instr.result!, state ? state[instr.slotIndex]! : UNKNOWN);
          break;
        case "slot.write":
          if (state) state[instr.slotIndex] = { kind: "write", write: instr };
          break;
        case "br.label":
          exitsOf(instr.label)[instr.mode].push(state);
          state = null;
          break;
        case "early.return":
        case "throw":
          state = null;
          break;
        case "if":
        case "if.stmt":
          state = join([walk(instr.then, fork(state)), walk(instr.else, fork(state))]);
          break;
        case "labeled.block":
          state = join([walk(instr.body, state), ...exitsTo(instr.label, "break")]);
          break;
        case "while.loop":
        case "for.loop":
          state = walkLoop(instr, state);
          break;
        default:
          // A plain instruction writes no slot and holds no jump, so this leaves `state` as it is.
          state = walkUnmodelled(instr, state);
      }
    }
    return state;
  };

  const walkLoop = (loop: IrLoop, before: State): State => {
    const header = before ? [...before] : unknownState();
    const merges = new Map<number, SlotDef[]>();
    for (const slot of effectsOf(loop, effects).writeSlots) {
      const inputs = [header[slot]!];
      merges.set(slot, inputs);
      header[slot] = { kind: "merge", loop, inputs };
    }
    let afterCond: State;
    let back: State;
    if (loop.kind === "while.loop" && loop.postCond) {
      const afterBody = join([walk(loop.body, header), ...exitsTo(loop.loopLabel, "continue")]);
      afterCond = back = walk(loop.cond, afterBody);
    } else {
      afterCond = walk(loop.cond, header);
      const afterBody = join([walk(loop.body, fork(afterCond)), ...exitsTo(loop.loopLabel, "continue")]);
      back = loop.kind === "for.loop" ? walk(loop.update, afterBody) : afterBody;
    }
    if (back) for (const [slot, inputs] of merges) inputs.push(back[slot]!);
    const after = join([afterCond, ...exitsTo(loop.loopLabel, "break")]);
    return before ? after : null;
  };

  /** Everything `instr` writes becomes unknown; its reads and its jumps out see that frozen state. */
  const walkUnmodelled = (instr: IrInstr, before: State): State => {
    const frozen = before ? before : unknownState();
    for (const slot of effectsOf(instr, effects).writeSlots) frozen[slot] = UNKNOWN;
    forEachInstrDeep(instr, (nested) => {
      if (nested.kind === "slot.read") reaching.set(nested.result!, frozen[nested.slotIndex]!);
      else if (nested.kind === "br.label") exitsOf(nested.label)[nested.mode].push([...frozen]);
    });
    return before ? frozen : null;
  };

  if (!cfg) {
    walk(entry.instrs, new Array<SlotDef>(slotCount).fill(ENTRY));
    return { reaching };
  }

  const blocks = new Map<number, IrBlock>(fn.blocks.map((block) => [block.id, block]));
  if (blocks.size !== fn.blocks.length) return undefined;
  const reachable = new Set([entry]);
  for (const block of reachable) {
    for (const target of blockSuccessors(block)) {
      const successor = blocks.get(target);
      if (!successor) return undefined;
      reachable.add(successor);
    }
  }

  // Allocate all inputs before walking any body. Edges can arrive in any
  // order, including at the entry or at a header that was already visited.
  const inputs = new Map<number, SlotDef[][]>();
  for (const block of reachable)
    inputs.set(
      block.id,
      Array.from({ length: slotCount }, () => (block === entry ? [ENTRY] : [])),
    );

  for (const block of reachable) {
    // Structured labels can leave nested buffers but never cross CFG blocks.
    exits.clear();
    const before = inputs.get(block.id)!.map((incoming): SlotDef => ({ kind: "merge", inputs: incoming }));
    const after = walk(block.instrs, before);
    if (!after) continue;
    for (const target of blockSuccessors(block)) {
      inputs.get(target)!.forEach((incoming, slot) => incoming.push(after[slot]!));
    }
  }
  for (const slots of inputs.values()) {
    for (const incoming of slots) if (!incoming.length) incoming.push(UNKNOWN);
  }
  return { reaching };
}

function fork(state: State): State {
  return state ? [...state] : null;
}

/** The state where every reachable input may have been taken. */
function join(states: readonly State[]): State {
  const live = states.filter((state): state is SlotDef[] => state !== null);
  if (live.length === 0) return null;
  return live[0]!.map((def, slot) => {
    const inputs = live.map((state) => state[slot]!);
    return inputs.every((input) => input === def) ? def : { kind: "merge", inputs };
  });
}
