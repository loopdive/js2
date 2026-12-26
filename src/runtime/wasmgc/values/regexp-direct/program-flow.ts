// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8988) What a compiled pattern's program tells before it runs: whether it can become a function of its own, which
 * units can come first behind an instruction, and which instructions a jump or a backtrack enters.
 */
import { INSTR_WIDTH, ReOp, type NativeRegExpLiteralProgram } from "../../../contracts/regexp-bytecode.js";
import { consumedUnits, disjoint, sameUnits, shareOfText, testCost, union, type UnitSet } from "./unit-set.js";

/** Above either bound the interpreter's shared loop is the better trade for the module's size. */
const MAX_INSTRUCTIONS = 400;
const MAX_TEST_COST = 32;

const DIRECT_OPS: ReadonlySet<number> = new Set([
  ReOp.CHAR,
  ReOp.CHARI,
  ReOp.ANY,
  ReOp.CLASS,
  ReOp.SPLIT,
  ReOp.JMP,
  ReOp.SAVE,
  ReOp.MATCH,
  ReOp.BOL,
  ReOp.EOL,
  ReOp.WBOUND,
  ReOp.PROGRESS,
  ReOp.CLEAR,
]);

export interface PatternStep {
  readonly op: number;
  readonly a: number;
  readonly b: number;
  /** The units it accepts, where it consumes one. */
  readonly units: UnitSet | undefined;
}

type Program = Pick<NativeRegExpLiteralProgram, "prog" | "classTable" | "isInterpreted">;

function patternSteps({ prog, classTable }: Program): PatternStep[] {
  const steps: PatternStep[] = [];
  for (let at = 0; at < prog.length; at += INSTR_WIDTH) {
    const [op, a, b] = [prog[at]!, prog[at + 1]!, prog[at + 2]!];
    steps.push({ op, a, b, units: consumedUnits(op, a, b, classTable) });
  }
  return steps;
}

/** The steps of a program that becomes a function of its own, or undefined where the interpreter keeps it. */
export function directPatternSteps(program: Program): readonly PatternStep[] | undefined {
  if (program.isInterpreted || program.prog.length > MAX_INSTRUCTIONS * INSTR_WIDTH) return undefined;
  const steps = patternSteps(program);
  return steps.every(({ op, units }) => DIRECT_OPS.has(op) && (!units || testCost(units) <= MAX_TEST_COST))
    ? steps
    : undefined;
}

/** The steps that can consume the next unit from `entries` on, or undefined where a match may end without one. */
function consumingSteps(steps: readonly PatternStep[], entries: readonly number[]): readonly number[] | undefined {
  const seen = new Set<number>();
  const consuming: number[] = [];
  const pending = [...entries];
  while (pending.length) {
    const at = pending.pop()!;
    if (seen.has(at)) continue;
    seen.add(at);
    const { op, a, b, units } = steps[at]!;
    if (op === ReOp.MATCH) return undefined;
    if (units) consuming.push(at);
    else if (op === ReOp.SPLIT) pending.push(a, b);
    else pending.push(op === ReOp.JMP ? a : at + 1);
  }
  return consuming;
}

const unitsOf = (steps: readonly PatternStep[], consuming: readonly number[]): UnitSet =>
  consuming.reduce<UnitSet>((all, at) => union(all, steps[at]!.units!), []);

/**
 * The units of which one must come next for a match from step `from`, or undefined where a match may end without one.
 * Assertions count as holding, so the set may be too large.
 */
export function firstUnits(steps: readonly PatternStep[], from: number): UnitSet | undefined {
  const consuming = consumingSteps(steps, [from]);
  const first = consuming && unitsOf(steps, consuming);
  return first && testCost(first) <= MAX_TEST_COST ? first : undefined;
}

/**
 * The units a greedy loop over one consuming step accepts, where the split at `at` is the head of one: its first arm
 * consumes one unit and comes back.
 */
export function unitLoop(steps: readonly PatternStep[], at: number): UnitSet | undefined {
  const { op, a: body } = steps[at]!;
  if (op !== ReOp.SPLIT || body + 1 >= steps.length) return undefined;
  const behind = steps[body + 1]!;
  return body + 1 === at || (behind.op === ReOp.JMP && behind.a === at) ? steps[body]!.units : undefined;
}

/** The steps a jump or a backtrack enters, the first step among them, in order. A {@link unitLoop} runs in place. */
export function enteredSteps(steps: readonly PatternStep[]): readonly number[] {
  const entered = new Set<number>();
  const pending = [0];
  while (pending.length) {
    let at = pending.pop()!;
    if (entered.has(at)) continue;
    entered.add(at);
    while (steps[at]!.op !== ReOp.MATCH && steps[at]!.op !== ReOp.JMP && steps[at]!.op !== ReOp.SPLIT) at++;
    const { op, a, b } = steps[at]!;
    if (op === ReOp.JMP || (op === ReOp.SPLIT && !unitLoop(steps, at))) pending.push(a);
    if (op === ReOp.SPLIT) pending.push(b);
  }
  return [...entered].sort((left, right) => left - right);
}

/** Whether only the first position of a search can match: the pattern starts with a `^` that has no `m`. */
export function matchesOnlyAtStart(steps: readonly PatternStep[]): boolean {
  const first = steps.find(({ op }) => op !== ReOp.SAVE)!;
  return first.op === ReOp.BOL && first.a === 0;
}

/**
 * (#9152) The split of the greedy loop over one set that a pattern begins with (`x+`, `x*`), where nothing behind the
 * loop can start with a unit of the set. Every attempt from a place in one run of such units leaves the loop at the
 * run's end and does the same from there, so where the first fails, the next place to try is that end. A jump back would
 * enter the loop at a later place: none may exist.
 */
export function leadingLoop(steps: readonly PatternStep[]): number | undefined {
  const split = steps.findIndex(({ op, units }) => op !== ReOp.SAVE && !units);
  const looped = unitLoop(steps, split);
  if (!looped || !steps.slice(0, split).every(({ units }) => !units || sameUnits(units, looped))) return undefined;
  const { a: body, b: behind } = steps[split]!;
  const first = firstUnits(steps, behind);
  const jumps = steps.slice(Math.max(split, body + 1) + 1);
  const comesBack = jumps.some(
    ({ op, a, b }) => (op === ReOp.JMP && a <= split) || (op === ReOp.SPLIT && Math.min(a, b) <= split),
  );
  return first && disjoint(looped, first) && !comesBack ? split : undefined;
}

/** A shorter stride costs a text full of its units more than it saves others. */
const MIN_STRIDE = 4;
/** A longer window skips little more: long patterns accept most units somewhere. */
const MAX_WINDOW = 16;
/** How many units a pattern may begin with before the ones that tell it apart, as in `(^|[^\\])"...`. */
const MAX_LEAD = 3;
/** Where more of a text than this is in the window's set, the test would seldom skip anything. */
const MAX_WINDOW_SHARE = 0.3;

export interface SearchWindow {
  readonly size: number;
  /** How many places the window's last unit rules out: all of its places but the last ones, its lead. */
  readonly stride: number;
  readonly units: UnitSet;
}

/**
 * (#9152) A window of `size` units and the `units` a match can have in it behind its lead: every match is at least that
 * long, so where the window's last unit is none of them, no match begins in the first `stride` places. The window that
 * skips most is taken; undefined where none skips enough. Assertions count as holding, as in {@link firstUnits}.
 */
export function searchWindow(steps: readonly PatternStep[]): SearchWindow | undefined {
  const places = unitsByPlace(steps);
  let best: (SearchWindow & { readonly skipped: number }) | undefined;
  for (let lead = 0; lead <= MAX_LEAD; lead++) {
    let units: UnitSet = [];
    for (let size = lead + 1; size <= places.length; size++) {
      units = union(units, places[size - 1]!);
      const share = shareOfText(units);
      if (share > MAX_WINDOW_SHARE || testCost(units) > MAX_TEST_COST) break;
      const stride = size - lead;
      const skipped = stride * (1 - share);
      if (stride >= MIN_STRIDE && skipped > (best?.skipped ?? 0)) best = { size, stride, units, skipped };
    }
  }
  return best;
}

/** The units a match can have at each place from its start, as far as every match reaches. */
function unitsByPlace(steps: readonly PatternStep[]): readonly UnitSet[] {
  const places: UnitSet[] = [];
  let entries: readonly number[] = [0];
  while (places.length < MAX_WINDOW) {
    const consuming = consumingSteps(steps, entries);
    if (!consuming) break;
    places.push(unitsOf(steps, consuming));
    entries = consuming.map((at) => at + 1);
  }
  return places;
}
