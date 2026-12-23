// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which calls of a function body are in tail position: nothing stands between the call and the end of the function but
 * the result's own way out. The one rule for both pipelines (#602, #2554, #8731); which of these calls may give up its
 * caller's frame, and as which instruction, is the pass's decision.
 */
import type { Instr } from "./instructions.js";

type Return = Extract<Instr, { op: "return" }>;
export type TailCall = Extract<Instr, { op: "call" | "call_ref" }>;

export interface TailCallRule {
  /** Whether a call before `op` is one the pass asks about. */
  readonly leaves: (op: Return) => boolean;
  /** The frame-replacing call for `call`, or undefined where the ordinary call must stay. */
  readonly replace: (call: TailCall) => Instr | undefined;
  /** Whether a branch to a label whose end is in tail position counts as falling off it: an inlined body returns so. */
  readonly throughBranches?: true;
}

/** The first instruction from `at` that does more than store a value and read the same value back. */
function skipPassthrough(ops: readonly Instr[], at: number): number {
  const [store, load] = [ops[at], ops[at + 1]];
  if (store?.op === "local.tee") return at + 1;
  return store?.op === "local.set" && load?.op === "local.get" && load.index === store.index ? at + 2 : at;
}

/**
 * `body` with its tail calls replaced. `atEnd`: control that falls off `body` leaves the function (#2707c: an `if`
 * before a `return` puts the end of each arm there). A replaced call ends its sequence, since what followed it is dead.
 * A `try` is not entered: a frame-replacing call would take the handler with it (#1972). `labels`: whether each label
 * around `body`, innermost first, has its end in tail position.
 */
export function replaceTailCalls(
  body: Instr[],
  atEnd: boolean,
  rule: TailCallRule,
  labels: readonly boolean[] = [],
): Instr[] {
  const out: Instr[] = [];
  for (const [i, op] of body.entries()) {
    const after = skipPassthrough(body, i + 1);
    const next = body[after];
    const tail =
      next === undefined
        ? atEnd
        : next.op === "return"
          ? rule.leaves(next)
          : next.op === "br" && rule.throughBranches === true && labels[next.depth] === true;
    if (op.op === "call" || op.op === "call_ref") {
      const replaced = tail ? rule.replace(op) : undefined;
      if (replaced) return [...out, replaced];
      out.push(op);
    } else if (op.op === "if") {
      const arm = (ops: Instr[]) => replaceTailCalls(ops, tail, rule, [tail, ...labels]);
      out.push({ ...op, then: arm(op.then), ...(op.else && { else: arm(op.else) }) });
    } else if (op.op === "block" || op.op === "loop") {
      // A branch to a loop starts its next round.
      out.push({ ...op, body: replaceTailCalls(op.body, tail, rule, [tail && op.op === "block", ...labels]) });
    } else out.push(op);
  }
  return out;
}
