// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Direction } from "./branch-hints.js";
import { OP } from "./opcodes.js";
import { closesBlock, opensBlock } from "../wasm/code-immediates.js";

/** One arm of an `if`, or the instructions of any other block. */
interface Arm {
  calls: boolean;
  /** How many instructions it has, nested blocks included. */
  size: number;
  /** Its last instruction so far. An empty arm has none. */
  last?: number;
  /** Whether that instruction abandons the function. */
  abandons: boolean;
  /** How many blocks around it that instruction leaves, if it is a `br`. */
  jump?: number;
}

interface DecodedBody {
  readonly opcodes: readonly number[];
  readonly depths: ReadonlyMap<number, number>;
}

interface Frame {
  readonly opener?: number;
  /** The place of its `end`. */
  readonly end?: number;
  /** For an `if`: its position in the result, and what the test in front of it usually answers. */
  readonly branch?: { readonly site: number; readonly answer: Direction };
  /** The finished then arm of an `if` that has an else. */
  then?: Arm;
  arm: Arm;
}

const emptyArm = (): Arm => ({ calls: false, size: 0, abandons: false });
const isCall = (op: number) => op >= OP.call && op <= OP.return_call_ref;
const THROW_REF = 0x0a;
const ABANDONING: ReadonlySet<number> = new Set([OP.unreachable, OP.throw, OP.rethrow, THROW_REF]);

/**
 * What a test usually answers, by its last instruction. Most tests are guards of the compiler, and a guard holds:
 * the kind (an i32) is the expected one or in the expected range, a flag is not set, a whole value (an i64 on linear
 * memory) is not the exception, null. `i64.lt_u` asks for the common small numbers: for a small integer among the
 * values, or for a double with a small exponent.
 */
const AGAINST_CONSTANT: ReadonlyMap<number, 0 | 1> = new Map([
  [OP.i32_eq, 1],
  [OP.i32_ne, 0],
  [OP.i32_le_u, 1],
  [OP.i32_gt_u, 0],
  [OP.i32_and, 0],
  [OP.i64_eq, 0],
  [OP.i64_lt_u, 1],
]);
/** Nothing is missing, of two facts both are true, and an index is less than the length. */
const OTHERWISE: ReadonlyMap<number, 0 | 1> = new Map([
  [OP.i32_eqz, 0],
  [OP.i64_eqz, 0],
  [OP.i32_and, 1],
  [OP.i32_lt_u, 1],
  [OP.i32_gt_u, 1],
  [OP.i32_le_u, 0],
  [OP.i32_ge_u, 0],
]);

/**
 * A guard of the compiler has little to do in the rare case: it calls a helper or loads from another place. An arm with
 * more instructions than this is code of the program or of an inlined function, and may well be the one that runs.
 */
const LARGEST_RARE_ARM = 40;

/** The usual answer of the test that ends in front of `end`. */
function usualAnswer(opcodes: readonly number[], end: number): Direction {
  const kept = opcodes[end - 1] === OP.local_tee;
  const last = kept ? end - 2 : end - 1;
  const test = opcodes[last]!;
  // An address that is loaded, tested and kept is the one of an object.
  if (kept && test === OP.i32_load) return 1;
  const operand = opcodes[last - 1];
  const withConstant = operand === OP.i32_const || operand === OP.i64_const;
  // What a global holds is no length but the limit of a memory area, and an address seldom passes it.
  const isLess = test === OP.i32_lt_u || test === OP.i32_gt_u;
  if (isLess && !withConstant && opcodes.slice(last - 2, last).includes(OP.global_get)) return 0;
  return (withConstant ? AGAINST_CONSTANT : OTHERWISE).get(test) ?? null;
}

/**
 * The rules for an `if`; the first that applies decides (#8977 and #9402 have the measurements). The last two only call
 * a small arm rare:
 *
 * 1. An arm that abandons the function is rare.
 * 2. No guess where one arm leaves a loop and the other does not. The engine takes what only rare branches lead to for
 *    rare code, up to the end of the function, and keeps no values in registers there (#9460).
 * 3. The test answers what it usually does.
 * 4. An arm that holds the only call is rare.
 */
function likelyArm(answer: Direction, then: Arm, otherwise: Arm, leavesLoop: (arm: Arm) => boolean): Direction {
  if (then.abandons !== otherwise.abandons) return then.abandons ? 0 : 1;
  if (leavesLoop(then) !== leavesLoop(otherwise)) return null;
  const likely = answer ?? (then.calls === otherwise.calls ? null : then.calls ? 0 : 1);
  const rare = likely === 1 ? otherwise : then;
  return rare.size > LARGEST_RARE_ARM ? null : likely;
}

/** The place of the `end` of each block, by the place where it opens. */
function blockEnds(opcodes: readonly number[]): ReadonlyMap<number, number> {
  const ends = new Map<number, number>();
  const open: number[] = [];
  for (const [i, op] of opcodes.entries()) {
    if (opensBlock(op)) open.push(i);
    else if (closesBlock(op) && open.length) ends.set(open.pop()!, i);
  }
  return ends;
}

/** Whether nothing but `end`s stands between the place `at`, directly in the last of `frames`, and the end of a loop. */
function endsLoop(frames: readonly Frame[], at: number): boolean {
  for (let i = frames.length - 1; i > 0 && frames[i]!.end === at; i--, at++)
    if (frames[i]!.opener === OP.loop) return true;
  return false;
}

/** Whether a jump out of `depth` blocks leads to the code behind a loop that it is in. */
function jumpLeavesLoop(frames: readonly Frame[], depth: number): boolean {
  const target = frames.length - 1 - depth;
  // The outermost block is the function.
  if (target <= 0) return false;
  if (frames.slice(target + 1).some(({ opener }) => opener === OP.loop)) return true;
  const { opener, end } = frames[target]!;
  return opener !== OP.loop && end !== undefined && endsLoop(frames.slice(0, target), end + 1);
}

/**
 * One direction per `if` and `br_if` of a decoded function, read off its instructions alone; `depths` has the depth of
 * each `br` and `br_if` by its place among them. A wrong guess costs time, never correctness.
 *
 * `br_if; drop` is a jump that takes a value along: it leaves a block early with the result of its quick test, and that
 * is the usual case. One that leaves a loop, or goes round it from its end, gets no guess. Any other one leaves the code
 * that usually runs, and is rare.
 */
export function staticBranchDirections({ opcodes, depths }: DecodedBody): Direction[] {
  const directions: Direction[] = [];
  const frames: Frame[] = [{ arm: emptyArm() }];
  const ends = blockEnds(opcodes);
  /** Whether the block that ended last abandons the function. */
  let abandoned = false;
  for (const [i, op] of opcodes.entries()) {
    const frame = frames.at(-1)!;
    const { arm } = frame;
    if (op === OP.else) {
      frame.then = arm;
      frame.arm = emptyArm();
    } else if (closesBlock(op)) {
      const { branch, then } = frame;
      const [first, second] = then ? [then, arm] : [arm, emptyArm()];
      if (branch) {
        const leavesLoop = ({ last, jump = 0 }: Arm): boolean => last !== OP.return && jumpLeavesLoop(frames, jump);
        directions[branch.site] = likelyArm(branch.answer, first, second, leavesLoop);
      }
      frames.pop();
      const outer = frames.at(-1);
      if (!outer) break;
      abandoned = first.abandons && (!branch || second.abandons);
      outer.arm.calls ||= first.calls || second.calls;
      outer.arm.size += first.size + second.size;
      outer.arm.last = op;
      outer.arm.abandons = false;
      outer.arm.jump = undefined;
    } else {
      // Behind the end of a block that never goes on, wasm-opt writes `unreachable` for the type checker alone.
      arm.abandons = op === OP.unreachable && arm.last === OP.end ? abandoned : ABANDONING.has(op);
      arm.calls ||= isCall(op);
      arm.size++;
      arm.last = op;
      arm.jump = op === OP.br ? depths.get(i) : undefined;
      if (op === OP.if) {
        frames.push({
          opener: op,
          end: ends.get(i),
          branch: { site: directions.length, answer: usualAnswer(opcodes, i) },
          arm: emptyArm(),
        });
        directions.push(null);
      } else if (opensBlock(op)) frames.push({ opener: op, end: ends.get(i), arm: emptyArm() });
      else if (op === OP.br_if) {
        const isExit = jumpLeavesLoop(frames, depths.get(i)!) !== endsLoop(frames, i + 1);
        directions.push(isExit ? null : opcodes[i + 1] === OP.drop ? 1 : 0);
      }
    }
  }
  return directions;
}
