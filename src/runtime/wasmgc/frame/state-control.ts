// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The control flow of a frame's states as nested blocks (Ramsey, "Beyond Relooper", 2022). Only a state that something
 * outside the forward flow enters (a resume, a handler, a loop's back edge) goes through the dispatch at the head. Every
 * other state follows its predecessor directly, so an engine sees which values reach it: through the dispatch each value
 * that crosses states would be live in every state, and the engine's register allocation would grow with the square of
 * the function.
 *
 * Nested blocks alone would be as deep as the function is long, so the dispatch also takes every {@link LONGEST_WAY}th
 * state on a way, and its own arms stand in groups.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Leaves for a state, `inside` so many blocks that the state's own code opened. */
export type Jump = (target: number, inside?: number) => NeutralInstr[];

export interface StateControl {
  /** The states each state may go to. */
  readonly successors: readonly (readonly number[])[];
  /** The states that the cell may name when the function is entered or a throw is caught. */
  readonly entries: Iterable<number>;
  /** The code of a state, which never runs off its end. */
  emit(state: number, jump: Jump, isSmaller: (left: number, right: number) => boolean): NeutralInstr[];
  /** Makes the cell name `target` before a jump from `source`; `dispatched` where the dispatch reads it next. */
  move(source: number, target: number, dispatched: boolean): NeutralInstr[];
  /** Reads the cell. */
  readonly read: readonly NeutralInstr[];
}

/** The parent of the states that the dispatch enters. */
const DISPATCH = -1;
const LOOP = "loop";
/** The passes behind this one walk the blocks by recursion, as `codeOf` does. */
const LONGEST_WAY = 256;
const GROUP = 64;
type Label = number | typeof LOOP;

const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });

/** `inner` and behind it the arms, each at the end of a block: leaving `n` blocks from within `inner` runs arm `n`. */
export const armsBehind = (inner: NeutralInstr[], arms: readonly NeutralInstr[][]): NeutralInstr[] =>
  arms.reduce((code, arm) => [block(code), ...arm], inner);

/** Goes from within the blocks of {@link armsBehind} to the arm of the read state, or to `otherwise` where it has none. */
export function branchByState(
  read: readonly NeutralInstr[],
  armOf: ReadonlyMap<number, number>,
  otherwise: number,
): NeutralInstr[] {
  const first = Math.min(...armOf.keys());
  const length = Math.max(...armOf.keys()) - first + 1;
  const targets = Array.from({ length }, (_, index) => armOf.get(first + index) ?? otherwise);
  // A state below the first one wraps around to a high index.
  const index: NeutralInstr[] = first === 0 ? [] : [{ op: "i32.const", value: first }, { op: "i32.sub" }];
  return [...read, ...index, { op: "br_table", targets, defaultDepth: otherwise }];
}

/** The states that the dispatch enters: the given ones, the targets of back edges, and one on each stretch of a long way. */
function dispatchedStates({ successors, entries }: Pick<StateControl, "successors" | "entries">): Set<number> {
  const dispatched = new Set(entries);
  const way = successors.map(() => 0);
  for (const [state, targets] of successors.entries()) {
    if (way[state]! >= LONGEST_WAY) dispatched.add(state);
    const next = dispatched.has(state) ? 1 : way[state]! + 1;
    for (const target of targets)
      if (target <= state) dispatched.add(target);
      else way[target] = Math.max(way[target]!, next);
  }
  return dispatched;
}

/** The state that every way to a state passes last, and how many states each one leads in this way, itself included. */
function dominators(successors: StateControl["successors"], entries: ReadonlySet<number>) {
  const parents: (number | undefined)[] = successors.map((_, state) => (entries.has(state) ? DISPATCH : undefined));
  const common = (left: number, right: number): number => {
    let [a, b] = [left, right];
    while (a !== b) {
      if (a > b) a = parents[a]!;
      else b = parents[b]!;
    }
    return a;
  };
  // Each forward edge leads to a higher number, so a state's parent is known when the walk comes to it.
  for (const [state, targets] of successors.entries()) {
    if (parents[state] === undefined) continue;
    for (const target of targets)
      if (!entries.has(target))
        parents[target] = parents[target] === undefined ? state : common(parents[target], state);
  }
  const sizes = successors.map(() => 1);
  for (let state = successors.length - 1; state > 0; state--) {
    const parent = parents[state];
    if (parent !== undefined && parent !== DISPATCH) sizes[parent] = sizes[parent]! + sizes[state]!;
  }
  return { parents, sizes };
}

/** The states as one loop, whose head goes to the state that the cell names. */
export function structuredStates({ successors, entries, emit, move, read }: StateControl): NeutralInstr {
  const dispatched = dispatchedStates({ successors, entries });
  const arrivals = successors.map(() => 0);
  for (const target of successors.flat()) arrivals[target]!++;
  const { parents, sizes } = dominators(successors, dispatched);
  /** Whether a state has an arm of its own; any other stands where the one jump to it is. */
  const hasArm = (state: number): boolean => dispatched.has(state) || arrivals[state]! > 1;
  /** The states with an arm, by parent. */
  const arms = new Map<number, number[]>();
  for (const [state, parent] of parents.entries())
    if (parent !== undefined && hasArm(state)) arms.set(parent, [...(arms.get(parent) ?? []), state]);

  /** How many states stand where a jump to `state` is. */
  const following = (state: number): number => (hasArm(state) ? 0 : sizes[state]!);
  const isSmaller = (left: number, right: number): boolean => following(left) < following(right);
  /** `inner` within the blocks of the arms `own`, and the arms; `labels` are the blocks around it, the innermost first. */
  const withArms = (
    own: readonly number[],
    labels: readonly Label[],
    inner: (within: readonly Label[]) => NeutralInstr[],
  ): NeutralInstr[] =>
    armsBehind(
      inner([...own, ...labels]),
      own.map((state, index) => codeOf(state, [...own.slice(index + 1), ...labels])),
    );
  const codeOf = (state: number, labels: readonly Label[]): NeutralInstr[] =>
    withArms(arms.get(state) ?? [], labels, (within) => {
      const jump: Jump = (target, inside = 0) => {
        const label = within.indexOf(target);
        if (label >= 0) return [...move(state, target, false), { op: "br", depth: label + inside }];
        // Backwards, or into another group of the dispatch's arms.
        if (hasArm(target)) return [...move(state, target, true), { op: "br", depth: within.indexOf(LOOP) + inside }];
        return [...move(state, target, false), ...codeOf(target, [...Array<Label>(inside).fill(DISPATCH), ...within])];
      };
      return emit(state, jump, isSmaller);
    });

  const own = arms.get(DISPATCH)!;
  const groups = Array.from({ length: Math.ceil(own.length / GROUP) }, (_, index) =>
    own.slice(index * GROUP, (index + 1) * GROUP),
  );
  return {
    op: "loop",
    blockType: { kind: "empty" },
    body: [
      ...groups.map((group) =>
        // A state of a later group leaves this block.
        block(
          withArms(group, [DISPATCH, LOOP], () =>
            branchByState(read, new Map(group.map((state, arm) => [state, arm])), group.length),
          ),
        ),
      ),
      { op: "unreachable" },
    ],
  };
}
