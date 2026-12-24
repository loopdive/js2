// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Direction } from "./branch-hints.js";
import { OP } from "./opcodes.js";
import { closesBlock, opensBlock } from "../wasm/code-immediates.js";

/** One arm of an `if`. */
interface Arm {
  calls: boolean;
  /** Its last instruction so far. A missing or empty arm has none. */
  last?: number;
}

interface Frame {
  readonly opener?: number;
  /** What the comparison in front of an `if` usually answers. */
  readonly answer?: Direction;
  /** Position in the result for an `if`. */
  readonly site: number;
  /** The finished then arm of an `if` that has an else. */
  then?: Arm;
  arm: Arm;
}

const THROW_REF = 0x0a;
const abandons = ({ last }: Arm) => last === OP.unreachable || last === OP.throw || last === THROW_REF;
const isCall = (op: number) => op >= OP.call && op <= OP.return_call_ref;

/**
 * What a comparison with a constant usually answers. A program compares a kind, which is an i32, with the one it
 * expects, and a whole value, which is an i64 on linear memory, with an exception: undefined, null or a hole. Numbers are
 * the lowest of these i64 (`i64.lt_u`).
 */
const ANSWERS: ReadonlyMap<number, 0 | 1> = new Map([
  [OP.i32_eq, 1],
  [OP.i32_ne, 0],
  [OP.i32_gt_u, 0],
  [OP.i64_eq, 0],
  [OP.i64_ne, 1],
  [OP.i64_lt_u, 1],
]);
function usualAnswer(constant: number | undefined, test: number | undefined): Direction {
  if (test === OP.ref_is_null) return 0;
  const compares = constant === OP.i32_const || constant === OP.i64_const;
  return compares ? (ANSWERS.get(test!) ?? null) : null;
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
  if (abandons(then) !== abandons(otherwise)) return abandons(then) ? 0 : 1;
  const caller = then.calls === otherwise.calls ? undefined : then.calls ? then : otherwise;
  if (closesLoop && caller?.last === OP.br) return caller === then ? 1 : 0;
  if (answer !== null || !caller) return answer;
  return caller === then ? 0 : 1;
}

/**
 * One direction per `if` and `br_if` of a decoded function, read off its instructions alone. A wrong guess costs
 * time, never correctness. A `br_if` that carries a value, which `drop` throws away where it goes on, leaves with an
 * answer that was found at once: that is likely. Any other `br_if` gets none: V8 gains nothing from it.
 */
export function staticBranchDirections(opcodes: readonly number[]): Direction[] {
  const directions: Direction[] = [];
  const frames: Frame[] = [{ site: 0, arm: { calls: false } }];
  for (const [i, op] of opcodes.entries()) {
    const frame = frames.at(-1)!;
    const { arm } = frame;
    if (op === OP.else) {
      frame.then = arm;
      frame.arm = { calls: false };
    } else if (closesBlock(op)) {
      const { opener, answer = null, site, then = arm } = frames.pop()!;
      const outer = frames.at(-1);
      if (!outer) break;
      const otherwise = then === arm ? { calls: false } : arm;
      const closesLoop = outer.opener === OP.loop && opcodes[i + 1] === OP.end;
      if (opener === OP.if) directions[site] = likelyArm(answer, then, otherwise, closesLoop);
      outer.arm.calls ||= then.calls || otherwise.calls;
      outer.arm.last = op;
    } else {
      arm.calls ||= isCall(op);
      arm.last = op;
      if (opensBlock(op)) {
        const answer = usualAnswer(opcodes[i - 2], opcodes[i - 1]);
        frames.push({ opener: op, answer, site: directions.length, arm: { calls: false } });
      }
      if (op === OP.if) directions.push(null);
      if (op === OP.br_if) directions.push(opcodes[i + 1] === OP.drop ? 1 : null);
    }
  }
  return directions;
}
