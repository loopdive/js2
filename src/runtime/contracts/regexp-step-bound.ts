// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9140) Which RegExp programs may need the linear search (`regexp-linear-search-bodies.ts`): those it can run, unless
 * a bound proves that no attempt of the backtracking VM exhausts its step budget. A module that only holds programs
 * within the bound does without the linear search.
 */
import {
  INSTR_WIDTH,
  LINEAR_SAFE_OPS,
  type NativeRegExpLiteralProgram,
  RE_LINE_TERMINATOR_ESCAPES,
  REGEX_STEP_CAP,
  REGEX_STEP_CAP_PER_UNIT,
  ReOp,
} from "./regexp-bytecode.js";

type Program = Pick<NativeRegExpLiteralProgram, "prog" | "classTable">;
type Range = readonly [lo: number, hi: number];
const LINE_TERMINATORS = RE_LINE_TERMINATOR_ESCAPES.map(([unit]): Range => [unit, unit]);

/** Can `prog` run on the linear matcher? */
export function isLinearSafeProgram(prog: readonly number[]): boolean {
  for (let at = 0; at < prog.length; at += INSTR_WIDTH) if (!LINEAR_SAFE_OPS.includes(prog[at]!)) return false;
  return true;
}

/** Whether a search of `program` may exhaust its step budget and finish on the linear matcher. */
export function mayNeedLinearSearch(program: Program): boolean {
  return isLinearSafeProgram(program.prog) && !hasFewPaths(program.prog) && !hasOnePathPerUnit(program);
}

/**
 * The steps of all paths from `start` up to their consumers, or more than `limit`. `consumer` answers where a path goes
 * on behind the one it reached, if it does.
 */
function pathSteps(prog: readonly number[], start: number, limit: number, consumer: (pc: number) => number[]): number {
  const pending = [start];
  let steps = 0;
  while (pending.length > 0 && steps <= limit) {
    const pc = pending.pop()!;
    const [op, a, b] = prog.slice(pc * INSTR_WIDTH, (pc + 1) * INSTR_WIDTH) as [ReOp, number, number];
    steps++;
    if (op === ReOp.SPLIT) pending.push(b, a);
    else if (op === ReOp.JMP) pending.push(a);
    else if (op === ReOp.CHAR || op === ReOp.CHARI || op === ReOp.ANY || op === ReOp.CLASS || op === ReOp.CPCLASS)
      pending.push(...consumer(pc));
    else if (op !== ReOp.MATCH) pending.push(pc + 1);
  }
  return steps;
}

/** The program has no loop, and so few paths that all of them together stay within the budget of any subject. */
function hasFewPaths(prog: readonly number[]): boolean {
  const limit = REGEX_STEP_CAP / 100; // what the compiler counts at most
  return pathSteps(prog, 0, limit, (pc) => [pc + 1]) <= limit;
}

/**
 * Wherever an attempt stands, at most one consumer accepts the next code unit, so it reads each unit once; and the paths
 * to the consumers take no more steps than the budget grows by for a unit. (It grows up to a length of
 * `REGEX_STEP_CAP_LEN_SATURATION` units: a longer subject may still end at the RangeError.)
 */
function hasOnePathPerUnit(program: Program): boolean {
  const { prog } = program;
  const starts = new Set([0]);
  for (const start of starts) {
    const accepted: Range[] = [];
    let ambiguous = false;
    const steps = pathSteps(prog, start, REGEX_STEP_CAP_PER_UNIT, (pc) => {
      const units = firstUnits(program, pc);
      ambiguous ||= units.some(([lo, hi]) => accepted.some((other) => lo <= other[1] && other[0] <= hi));
      accepted.push(...units);
      starts.add(pc + 1);
      return [];
    });
    if (ambiguous || steps > REGEX_STEP_CAP_PER_UNIT) return false;
  }
  return true;
}

/** The code units with which the text that the consumer at `pc` accepts may begin. */
function firstUnits({ prog, classTable }: Program, pc: number): Range[] {
  const [op, a, b] = prog.slice(pc * INSTR_WIDTH, (pc + 1) * INSTR_WIDTH) as [ReOp, number, number];
  if (op === ReOp.CHAR) return [[a, a]];
  // `a` is folded: the VM folds the subject's A-Z alone.
  if (op === ReOp.CHARI)
    return a >= 0x61 && a <= 0x7a
      ? [
          [a - 0x20, a - 0x20],
          [a, a],
        ]
      : [[a, a]];
  const members = op === ReOp.ANY ? complement(a === 0 ? LINE_TERMINATORS : []) : classMembers(classTable, a, b !== 0);
  const units = members.filter(([lo]) => lo <= 0xffff).map(([lo, hi]): Range => [lo, Math.min(hi, 0xffff)]);
  // A code point above 0xFFFF begins with a lead surrogate.
  return members.some(([, hi]) => hi > 0xffff) ? [...units, [0xd800, 0xdbff]] : units;
}

function classMembers(classTable: readonly number[], at: number, negated: boolean): Range[] {
  const ranges = Array.from(
    { length: classTable[at]! },
    (_, i): Range => [classTable[at + 1 + 2 * i]!, classTable[at + 2 + 2 * i]!],
  );
  return negated ? complement(ranges) : ranges;
}

/** The code points outside `ranges`, which are in order. */
function complement(ranges: readonly Range[]): Range[] {
  const gaps: Range[] = [];
  let from = 0;
  for (const [lo, hi] of ranges) {
    if (lo > from) gaps.push([from, lo - 1]);
    from = hi + 1;
  }
  return from <= 0x10ffff ? [...gaps, [from, 0x10ffff]] : gaps;
}
