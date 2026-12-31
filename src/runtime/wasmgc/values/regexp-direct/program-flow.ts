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

/**
 * A greedy run over whole code points may read UTF-16 units instead when both surrogate halves
 * and every supplementary point belong to the class. The split goes straight back to the class,
 * without a capture or assertion between iterations. A disjoint exit can never stop inside a pair.
 * Keep searches that could begin inside a pair on the interpreter.
 */
function delimitedPointRuns(steps: PatternStep[], table: readonly number[]): boolean {
  const runs: number[] = [];
  for (const [at, step] of steps.entries()) {
    if (step.op !== ReOp.CPCLASS) continue;
    const { a, b } = step;
    // A single range covering both domains suffices. Other class tables keep their original code.
    if (b !== 0) return false;
    let covers = false;
    for (let i = a + 1; i < a + 1 + 2 * table[a]!; i += 2)
      if (table[i]! <= 0xd800 && table[i + 1]! >= 0x10ffff) covers = true;
    if (!covers) return false;
    steps[at] = { op: ReOp.CLASS, a, b, units: consumedUnits(ReOp.CLASS, a, b, table) };
    runs.push(at);
  }
  const first = firstUnits(steps, 0);
  if (!first || !disjoint(first, [[0xd800, 0xdfff]])) return false;
  return runs.every((at) => {
    const next = steps[at + 1]!;
    const split = next.op === ReOp.JMP ? next.a : at + 1;
    const head = steps[split]!;
    if (head.op !== ReOp.SPLIT || head.a !== at) return false;
    const exit = firstUnits(steps, head.b);
    return exit !== undefined && disjoint(steps[at]!.units!, exit);
  });
}

/** The steps of a program that becomes a function of its own, or undefined where the interpreter keeps it. */
export function directPatternSteps(program: Program): readonly PatternStep[] | undefined {
  if (program.isInterpreted || program.prog.length > MAX_INSTRUCTIONS * INSTR_WIDTH) return undefined;
  const steps = patternSteps(program);
  if (steps.some((step) => step.op === ReOp.CPCLASS) && !delimitedPointRuns(steps, program.classTable))
    return undefined;
  return steps.every(({ op, b, units }) =>
    op === ReOp.BACKREF ? b === 0 : DIRECT_OPS.has(op) && (!units || testCost(units) <= MAX_TEST_COST),
  )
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
    // A reference may be empty or begin with any captured unit.
    if (op === ReOp.MATCH || op === ReOp.BACKREF) return undefined;
    if (units) consuming.push(at);
    else if (op === ReOp.SPLIT) pending.push(a, b);
    else pending.push(op === ReOp.JMP ? a : at + 1);
  }
  return consuming;
}

/**
 * The units of which one must come next for a match from step `from`, or undefined where a match may end without one.
 * Assertions count as holding, so the set may be too large.
 */
export function firstUnits(steps: readonly PatternStep[], from: number): UnitSet | undefined {
  const first = consumingSteps(steps, [from])?.reduce<UnitSet>((all, at) => union(all, steps[at]!.units!), []);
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
  // Different starting positions can give a later reference different text, e.g. /(a+)b\1/ on "aaba".
  if (steps.some(({ op }) => op === ReOp.BACKREF)) return undefined;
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

/** A shorter window costs a text full of its units more than it saves others. */
const MIN_WINDOW = 4;
/** A longer window skips little more: long patterns accept most units somewhere. */
const MAX_WINDOW = 16;
/** Where more of a text than this is in the window's set, the test would seldom skip anything. */
const MAX_WINDOW_SHARE = 0.3;

export interface SearchWindow {
  /** How many units of a match come before the window. */
  readonly lead: number;
  readonly size: number;
  readonly units: UnitSet;
}

/** The units a match can have at each of its first places, as far as every match goes. */
function unitsByPlace(steps: readonly PatternStep[]): UnitSet[] {
  const places: UnitSet[] = [];
  let entries: readonly number[] = [0];
  while (places.length < 2 * MAX_WINDOW) {
    const consuming = consumingSteps(steps, entries);
    if (!consuming) break;
    places.push(consuming.reduce<UnitSet>((all, at) => union(all, steps[at]!.units!), []));
    entries = consuming.map((at) => at + 1);
  }
  return places;
}

/** The window that begins with `places` and skips most, or undefined where none skips enough. */
function bestWindow(places: readonly UnitSet[]): Omit<SearchWindow, "lead"> | undefined {
  let best: (Omit<SearchWindow, "lead"> & { readonly skipped: number }) | undefined;
  let units: UnitSet = [];
  for (const [at, place] of places.slice(0, MAX_WINDOW).entries()) {
    units = union(units, place);
    const size = at + 1;
    const share = shareOfText(units);
    if (share > MAX_WINDOW_SHARE || testCost(units) > MAX_TEST_COST) break;
    const skipped = size * (1 - share);
    if (size >= MIN_WINDOW && skipped > (best?.skipped ?? 0)) best = { size, units, skipped };
  }
  return best;
}

/**
 * (#9152) A window of `size` units and the `units` a match can have in it: every match is at least that long, so where
 * the window's last unit is none of them, no match begins in the `size` places from here. (#10197) A match may begin with
 * something that fits most units, as `(^|[^\\])"date"` does; the window then stands behind that. Assertions count as
 * holding, as in {@link firstUnits}.
 */
export function searchWindow(steps: readonly PatternStep[]): SearchWindow | undefined {
  const places = unitsByPlace(steps);
  for (let lead = 0; lead + MIN_WINDOW <= places.length; lead++) {
    const best = bestWindow(places.slice(lead));
    if (best) return { lead, size: best.size, units: best.units };
  }
  return undefined;
}
