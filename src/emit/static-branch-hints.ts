// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Direction } from "./branch-hints.js";
import { OP } from "./opcodes.js";
import { closesBlock, opensBlock } from "../wasm/code-immediates.js";

/** One arm of an `if`, or the instructions of any other block. */
interface Arm {
  calls: boolean;
  /** Its last instruction so far. An empty arm has none. */
  last?: number;
  /** Whether that instruction abandons the function. */
  abandons: boolean;
}

interface Frame {
  readonly opener?: number;
  /** For an `if`: its position in the result, and what the comparison in front of it usually answers. */
  readonly branch?: { readonly site: number; readonly answer: Direction };
  /** The finished then arm of an `if` that has an else. */
  then?: Arm;
  arm: Arm;
}

const emptyArm = (): Arm => ({ calls: false, abandons: false });
const isCall = (op: number) => op >= OP.call && op <= OP.return_call_ref;
const THROW_REF = 0x0a;
const ABANDONING: ReadonlySet<number> = new Set([OP.unreachable, OP.throw, OP.rethrow, THROW_REF]);

/**
 * What a comparison with a constant usually answers. A kind (an i32) is the expected one. A whole value (an i64 on linear
 * memory) is not the exception, null. `i64.lt_u` asks for the common small numbers: for a small integer among the
 * values, or for a double with a small exponent.
 */
const ANSWERS: ReadonlyMap<number, 0 | 1> = new Map([
  [OP.i32_eq, 1],
  [OP.i64_eq, 0],
  [OP.i64_lt_u, 1],
]);
/** `operand` and `test` are the last two instructions in front of the `if`. */
function usualAnswer(operand: number | undefined, test: number | undefined): Direction {
  const withConstant = operand === OP.i32_const || operand === OP.i64_const;
  return withConstant ? (ANSWERS.get(test!) ?? null) : null;
}

/**
 * The rules for an `if`; the first that applies decides (#8977 has their measurements):
 *
 * 1. An arm that abandons the function is rare.
 * 2. The body of a loop, `loop … if (more) { … br $loop } end`, is likely where it holds the only call: leaving the loop
 *    is rare. The decoder keeps no depths, so any `br` at that place counts as the one to the loop.
 * 3. The comparison answers what it usually does.
 * 4. An arm that holds the only call is rare.
 */
function likelyArm(answer: Direction, then: Arm, otherwise: Arm, closesLoop: boolean): Direction {
  if (then.abandons !== otherwise.abandons) return then.abandons ? 0 : 1;
  const caller = then.calls === otherwise.calls ? undefined : then.calls ? then : otherwise;
  if (closesLoop && caller?.last === OP.br) return caller === then ? 1 : 0;
  if (answer !== null || !caller) return answer;
  return caller === then ? 0 : 1;
}

/**
 * One direction per `if` and `br_if` of a decoded function, read off its instructions alone. A wrong guess costs
 * time, never correctness.
 *
 * `br_if; drop` is a jump that takes a value along: it leaves a block early with the result of its quick test, and that
 * is the usual case. Any other `br_if` gets no direction: V8 gains nothing from it.
 */
export function staticBranchDirections(opcodes: readonly number[]): Direction[] {
  const directions: Direction[] = [];
  const frames: Frame[] = [{ arm: emptyArm() }];
  /** Whether the block that ended last abandons the function. */
  let abandoned = false;
  for (const [i, op] of opcodes.entries()) {
    const frame = frames.at(-1)!;
    const { arm } = frame;
    if (op === OP.else) {
      frame.then = arm;
      frame.arm = emptyArm();
    } else if (closesBlock(op)) {
      const { opener, branch, then } = frames.pop()!;
      const outer = frames.at(-1);
      if (!outer) break;
      const [first, second] = then ? [then, arm] : [arm, emptyArm()];
      if (branch) {
        const closesLoop = outer.opener === OP.loop && opcodes[i + 1] === OP.end;
        directions[branch.site] = likelyArm(branch.answer, first, second, closesLoop);
      }
      abandoned = first.abandons && (!branch || second.abandons);
      outer.arm.calls ||= first.calls || second.calls;
      outer.arm.last = op;
      outer.arm.abandons = false;
    } else {
      // Behind the end of a block that never goes on, wasm-opt writes `unreachable` for the type checker alone.
      arm.abandons = op === OP.unreachable && arm.last === OP.end ? abandoned : ABANDONING.has(op);
      arm.calls ||= isCall(op);
      arm.last = op;
      if (op === OP.if) {
        frames.push({
          opener: op,
          branch: { site: directions.length, answer: usualAnswer(opcodes[i - 2], opcodes[i - 1]) },
          arm: emptyArm(),
        });
        directions.push(null);
      } else if (opensBlock(op)) frames.push({ opener: op, arm: emptyArm() });
      else if (op === OP.br_if) directions.push(opcodes[i + 1] === OP.drop ? 1 : null);
    }
  }
  return directions;
}
