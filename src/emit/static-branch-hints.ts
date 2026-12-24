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
 * The rules (#8977 has their measurements): an arm that abandons the function is rare, and so is one that holds the
 * only call. The exception is the body of a loop, `loop … if (more) { … br $loop } end`: leaving the loop is rare. The
 * decoder keeps no depths, so any `br` at that place counts as the one to the loop.
 */
function likelyArm(then: Arm, otherwise: Arm, closesLoop: boolean): Direction {
  if (abandons(then) !== abandons(otherwise)) return abandons(then) ? 0 : 1;
  if (then.calls === otherwise.calls) return null;
  const isLoopBody = closesLoop && (then.calls ? then : otherwise).last === OP.br;
  return isLoopBody === then.calls ? 1 : 0;
}

/**
 * One direction per `if` and `br_if` of a decoded function, read off its instructions alone. A wrong guess costs
 * time, never correctness. A `br_if` gets none: V8 gains nothing from it.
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
      const { opener, site, then = arm } = frames.pop()!;
      const outer = frames.at(-1);
      if (!outer) break;
      const otherwise = then === arm ? { calls: false } : arm;
      const closesLoop = outer.opener === OP.loop && opcodes[i + 1] === OP.end;
      if (opener === OP.if) directions[site] = likelyArm(then, otherwise, closesLoop);
      outer.arm.calls ||= then.calls || otherwise.calls;
      outer.arm.last = op;
    } else {
      arm.calls ||= isCall(op);
      arm.last = op;
      if (opensBlock(op)) frames.push({ opener: op, site: directions.length, arm: { calls: false } });
      if (op === OP.if || op === OP.br_if) directions.push(null);
    }
  }
  return directions;
}
