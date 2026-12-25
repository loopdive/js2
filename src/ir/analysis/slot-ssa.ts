// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// SSA view over slots (#7683, ADR-0023 decision A, step 1).
//
// Loop-carried state lives in mutable slots, so the IR itself has no value to
// ask "what does this read see?". This analysis answers it without changing
// the IR: for each `slot.read` it gives the reaching definition, which is one
// `slot.write`, the function-entry default, or a merge at a loop header or
// after a branch. A merge is the phi the IR does not materialize. Behind a
// branch, the definition can carry what the branch tested.
//
// Where two ways join, only the tests that both have in common are kept.
// Definitions are given up in one place only. `forof.*`, `try` and `switch` are
// not modelled: every slot written inside one (including the slots the
// instruction keeps its own state in) reads as `unknown` inside it and after
// it. An unknown is never a guess, so a consumer that needs a fact simply
// does not get one.

import {
  forEachInstrDeep,
  type IrBlockId,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrInstrSlotWrite,
  type IrInstrWhileLoop,
  type IrLabelId,
  type IrValueId,
} from "../core/nodes.js";
import { successorsOf } from "../core/node-questions.js";
import { effectsOf } from "./effects.js";
import { slotTestsOf, type SlotTest } from "./slot-tests.js";

export type IrLoop = IrInstrWhileLoop | IrInstrForLoop;
type IrBranch = IrInstrIf | IrInstrIfStmt;
export const isIrLoop = (instr: IrInstr): instr is IrLoop =>
  instr.kind === "for.loop" || instr.kind === "while.loop";

/** Where a slot gets a value. */
export type SlotValue =
  | { readonly kind: "entry" }
  | { readonly kind: "unknown" }
  | { readonly kind: "write"; readonly write: IrInstrSlotWrite }
  | SlotMerge;

/** One of `inputs`, by the way taken: at the head of `loop`, behind `branch`, or where other ways join. */
export interface SlotMerge {
  readonly kind: "merge";
  readonly loop?: IrLoop;
  /** Its inputs are the definitions at the end of `then` and of `else`. */
  readonly branch?: IrBranch;
  readonly inputs: readonly SlotDef[];
}

export type SlotDef = SlotValue | SlotGuard;

/** The same value as `def`, on a way that is only taken where `test` holds. */
export interface SlotGuard {
  readonly kind: "guarded";
  readonly def: SlotDef;
  readonly test: SlotTest;
  /** The definition behind all the tests, and how many they are. */
  readonly tested: SlotValue;
  readonly tests: number;
}

export interface SlotSsa {
  /** Reaching definition of a `slot.read`, keyed by the read's result value. */
  readonly reaching: ReadonlyMap<IrValueId, SlotDef>;
}

/** The definition that `def` has the value of. */
export const unguarded = (def: SlotDef): SlotValue =>
  def.kind === "guarded" ? def.tested : def;

/** Every way to `def` writes the slot in the same pass of `loop`, for a slot that `loop` writes. */
export function isWrittenInPass(
  def: SlotDef,
  loop: IrLoop,
  seen = new Set<SlotDef>(),
): boolean {
  const value = unguarded(def);
  if (value.kind !== "merge") return value.kind === "write";
  if (seen.has(value)) return true;
  seen.add(value);
  return (
    value.loop !== loop &&
    value.inputs.every((input) => isWrittenInPass(input, loop, seen))
  );
}

const testsOf = (def: SlotDef): number =>
  def.kind === "guarded" ? def.tests : 0;

const ENTRY: SlotDef = { kind: "entry" };
const UNKNOWN: SlotDef = { kind: "unknown" };

/** One definition per slot; `null` is unreachable code. */
type State = SlotDef[] | null;

interface Exits {
  readonly break: State[];
  readonly continue: State[];
}

type EffectsCache = Map<IrInstr, ReturnType<typeof effectsOf>>;

/** Whether an instruction of `fn` touches slots that it does not name: `raw.wasm`, or a generator operation. */
export function hidesSlotUses(
  fn: IrFunction,
  effects: EffectsCache = new Map(),
): boolean {
  return fn.blocks.some(({ instrs }) =>
    instrs.some((instr) => effectsOf(instr, effects).allSlots),
  );
}

/**
 * The SSA view of `fn`, or `undefined` when the function keeps slot state the
 * walk cannot see: a block that branches back, a suspension plan, or an
 * instruction that touches slots it does not name (`raw.wasm`, generator ops).
 * With the definitions of the values, it says what the branches in front of a read tested.
 */
export function slotSsaOf(
  fn: IrFunction,
  defs?: ReadonlyMap<IrValueId, IrInstr>,
): SlotSsa | undefined {
  const effects: EffectsCache = new Map();
  if (fn.asyncPlan || hidesSlotUses(fn, effects)) return undefined;

  const slotCount = fn.slots?.length ?? 0;
  const unknownState = (): SlotDef[] =>
    new Array<SlotDef>(slotCount).fill(UNKNOWN);
  const reaching = new Map<IrValueId, SlotDef>();
  const exits = new Map<IrLabelId, Exits>();
  const exitsOf = (label: IrLabelId): Exits => {
    let entry = exits.get(label);
    if (!entry) exits.set(label, (entry = { break: [], continue: [] }));
    return entry;
  };
  const exitsTo = (label: IrLabelId | undefined, mode: keyof Exits): State[] =>
    label === undefined ? [] : (exits.get(label)?.[mode] ?? []);

  /** A copy of `state` for the way that is taken where `condition` holds, or where it does not. */
  const guard = (state: State, condition: IrValueId, holds: boolean): State => {
    const guarded = fork(state);
    if (!guarded || !defs) return guarded;
    for (const test of slotTestsOf(condition, holds, defs)) {
      const def = guarded[test.slot]!;
      const tested = unguarded(def);
      // The slot may have been written since the comparison read it.
      const isTested = test.reads.every(
        (read) => unguarded(reaching.get(read)!) === tested,
      );
      if (isTested)
        guarded[test.slot] = {
          kind: "guarded",
          def,
          test,
          tested,
          tests: testsOf(def) + 1,
        };
    }
    return guarded;
  };

  /** Walks `buffer` from `state`, which it owns, and returns the state after it. */
  const walk = (buffer: readonly IrInstr[], state: State): State => {
    for (const instr of buffer) {
      switch (instr.kind) {
        case "slot.read":
          reaching.set(
            instr.result!,
            state ? state[instr.slotIndex]! : UNKNOWN,
          );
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
          state = join(
            [
              walk(instr.then, guard(state, instr.cond, true)),
              walk(instr.else, guard(state, instr.cond, false)),
            ],
            instr,
          );
          break;
        case "labeled.block":
          state = join([
            walk(instr.body, state),
            ...exitsTo(instr.label, "break"),
          ]);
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
      const afterBody = join([
        walk(loop.body, header),
        ...exitsTo(loop.loopLabel, "continue"),
      ]);
      afterCond = walk(loop.cond, afterBody);
      back = guard(afterCond, loop.condValue, true);
    } else {
      afterCond = walk(loop.cond, header);
      const afterBody = join([
        walk(loop.body, guard(afterCond, loop.condValue, true)),
        ...exitsTo(loop.loopLabel, "continue"),
      ]);
      back =
        loop.kind === "for.loop" ? walk(loop.update, afterBody) : afterBody;
    }
    if (back) for (const [slot, inputs] of merges) inputs.push(back[slot]!);
    const after = join([
      guard(afterCond, loop.condValue, false),
      ...exitsTo(loop.loopLabel, "break"),
    ]);
    return before ? after : null;
  };

  /** Everything `instr` writes becomes unknown; its reads and its jumps out see that frozen state. */
  const walkUnmodelled = (instr: IrInstr, before: State): State => {
    const frozen = before ? before : unknownState();
    for (const slot of effectsOf(instr, effects).writeSlots)
      frozen[slot] = UNKNOWN;
    forEachInstrDeep(instr, (nested) => {
      if (nested.kind === "slot.read")
        reaching.set(nested.result!, frozen[nested.slotIndex]!);
      else if (nested.kind === "br.label")
        exitsOf(nested.label)[nested.mode].push([...frozen]);
    });
    return before ? frozen : null;
  };

  /** The states at the end of the blocks that branch to a block which is still to be walked. */
  const entries = new Map<IrBlockId, State[]>(
    fn.blocks.map(({ id }) => [id, []]),
  );
  entries
    .get(fn.blocks[0]!.id)!
    .push(new Array<SlotDef>(slotCount).fill(ENTRY));
  for (const { id, instrs, terminator } of fn.blocks) {
    const after = walk(instrs, join(entries.get(id)!));
    entries.delete(id);
    for (const { target } of successorsOf(terminator)) {
      const states = entries.get(target);
      if (!states) return undefined;
      states.push(fork(after));
    }
  }
  return { reaching };
}

function fork(state: State): State {
  return state ? [...state] : null;
}

/** The state where every reachable input may have been taken: the arms of `branch`, if it is given. */
function join(states: readonly State[], branch?: IrBranch): State {
  const live = states.filter((state): state is SlotDef[] => state !== null);
  if (live.length < 2) return live[0] ?? null;
  // Most slots have one definition on all ways, so only the others cost more than a look (a function can have
  // thousands of slots and of branches).
  return live[0]!.map((def, slot) =>
    live.every((state) => state[slot] === def)
      ? def
      : joinDefs(
          live.map((state) => state[slot]!),
          branch,
        ),
  );
}

function joinDefs(inputs: readonly SlotDef[], branch?: IrBranch): SlotDef {
  const value = unguarded(inputs[0]!);
  if (inputs.some((input) => unguarded(input) !== value))
    return { kind: "merge", branch, inputs };
  return inputs.reduce(sharedDef);
}

/** Of two definitions of one value, what both have in front of the branch that they part at. */
function sharedDef(one: SlotDef, other: SlotDef): SlotDef {
  let [longer, shorter] = [one, other];
  while (longer !== shorter) {
    if (testsOf(longer) < testsOf(shorter))
      [longer, shorter] = [shorter, longer];
    // Two different definitions of one value are not both without a test.
    longer = (longer as SlotGuard).def;
  }
  return longer;
}
