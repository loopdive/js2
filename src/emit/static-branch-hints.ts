// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Direction } from "./branch-hints.js";
import { GC, OP } from "./opcodes.js";
import { closesBlock, opensBlock } from "../wasm/code-immediates.js";
import { type DecodedBody, LoopExits, type OpenBlock } from "./loop-exits.js";

// The decoder packs prefixed instructions into one number in a branch profile.
const gc = (sub: number) => GC.prefix + 256 * (1 + sub);
const REF_TEST = gc(GC.ref_test);
const STRUCT_GET = gc(GC.struct_get);

/** A specialized access usually finds a non-null reference of the expected type.
 * The emitted br_if often leaves that path on a failed identity check or a set flag.
 * These are layout hints only. Both paths and the original tests remain in the code. */
export function referenceBranchDirection(ops: readonly number[], i: number): Direction {
  const test = ops[i - 1];
  const negated = test === OP.i32_eqz ? ops[i - 2] : undefined;
  if (test === OP.ref_is_null || negated === REF_TEST) return 0;
  if (ops[i] === OP.if) return test === REF_TEST ? 1 : null;
  return test === STRUCT_GET || negated === OP.ref_eq || negated === gc(GC.ref_test_null) ? 0 : null;
}

/** How some code ends. */
interface Exit {
  /** Whether it abandons the function. */
  readonly abandons: boolean;
  /** How many blocks around its own it leaves. Code that runs to its end leaves none, and goes on behind its block. */
  readonly jump: number;
}

/** One arm of an `if`, or the instructions of any other block. */
interface Arm {
  calls: boolean;
  /** How many instructions it has, nested blocks included. */
  size: number;
  /** Its last instruction so far. An empty arm has none. */
  last?: number;
  /** How that instruction ends it. */
  exit: Exit;
}

interface Frame extends OpenBlock {
  /** For an `if`: its position in the result, and what the test in front of it usually answers. */
  readonly branch?: { readonly site: number; readonly answer: Direction };
  /** The finished then arm of an `if` that has an else. */
  then?: Arm;
  arm: Arm;
}

const RUNS_THROUGH: Exit = { abandons: false, jump: 0 };
const ABANDONS: Exit = { abandons: true, jump: 0 };
const emptyArm = (): Arm => ({ calls: false, size: 0, exit: RUNS_THROUGH });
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
/**
 * Nothing is missing, and of two facts both are true. The comparison of two values is not here: `index < length` usually
 * holds, `limit < address` does not.
 */
const OTHERWISE: ReadonlyMap<number, 0 | 1> = new Map([
  [OP.i32_eqz, 0],
  [OP.i64_eqz, 0],
  [OP.i32_and, 1],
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
function likelyArm(answer: Direction, then: Arm, otherwise: Arm, leavesLoop: (exit: Exit) => boolean): Direction {
  if (then.exit.abandons !== otherwise.exit.abandons) return then.exit.abandons ? 0 : 1;
  if (leavesLoop(then.exit) !== leavesLoop(otherwise.exit)) return null;
  const likely = answer ?? (then.calls === otherwise.calls ? null : then.calls ? 0 : 1);
  const rare = likely === 1 ? otherwise : then;
  return rare.size > LARGEST_RARE_ARM ? null : likely;
}

/**
 * `result; result != exception; br_if; drop`: the quick way had an answer. A `br_if` with another test may take a value
 * along, too, but then mostly a constant, for a check that failed.
 */
const takesResultAlong = (opcodes: readonly number[], i: number): boolean =>
  opcodes[i + 1] === OP.drop && opcodes[i - 1] === OP.i64_ne && opcodes[i - 2] === OP.i64_const;

/**
 * One direction per `if` and `br_if` of a decoded function, read off its instructions alone. A wrong guess costs time,
 * never correctness.
 *
 * A `br_if` leaves the code that usually runs, and is rare, but for one that takes the result of a quick test along.
 * One that leaves a loop, or goes round it from its end, gets no guess.
 */
export function staticBranchDirections(body: DecodedBody): Direction[] {
  const { opcodes, depths } = body;
  const directions: Direction[] = [];
  const frames: Frame[] = [{ arm: emptyArm() }];
  const exits = new LoopExits(body);
  /** How the block ends that ended last. An `if` ends as the arm that does not abandon the function. */
  let ended = RUNS_THROUGH;
  for (const [i, op] of opcodes.entries()) {
    const frame = frames.at(-1)!;
    const { arm } = frame;
    if (op === OP.else) {
      frame.then = arm;
      frame.arm = emptyArm();
    } else if (closesBlock(op)) {
      const { branch, then } = frame;
      const [first, second] = then ? [then, arm] : [arm, emptyArm()];
      if (branch)
        directions[branch.site] = likelyArm(branch.answer, first, second, ({ jump }) => exits.byJump(frames, jump));
      frames.pop();
      const outer = frames.at(-1);
      if (!outer) break;
      ended = !branch || second.exit.abandons ? first.exit : second.exit;
      outer.arm.calls ||= first.calls || second.calls;
      outer.arm.size += first.size + second.size;
      outer.arm.last = op;
    } else {
      // Behind the end of a block that never goes on, wasm-opt writes `unreachable` for the type checker alone.
      if (op === OP.unreachable && arm.last === OP.end) arm.exit = { ...ended, jump: Math.max(ended.jump - 1, 0) };
      else if (op === OP.br) arm.exit = { abandons: false, jump: depths.get(i)! };
      else if (op === OP.return) arm.exit = { abandons: false, jump: frames.length - 1 };
      else arm.exit = ABANDONING.has(op) ? ABANDONS : RUNS_THROUGH;
      arm.calls ||= isCall(op);
      arm.size++;
      arm.last = op;
      if (op === OP.if) {
        frames.push({
          opener: op,
          end: exits.ends.get(i),
          branch: { site: directions.length, answer: usualAnswer(opcodes, i) },
          arm: emptyArm(),
        });
        directions.push(null);
      } else if (opensBlock(op)) frames.push({ opener: op, end: exits.ends.get(i), arm: emptyArm() });
      else if (op === OP.br_if) {
        const isExit = exits.byJump(frames, depths.get(i)!) !== exits.from(frames, i + 1);
        directions.push(isExit ? null : takesResultAlong(opcodes, i) ? 1 : 0);
      }
    }
  }
  return directions;
}
