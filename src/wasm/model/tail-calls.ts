// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which calls of a function body are in tail position: nothing stands between the call and the end of the function but
 * the result's own way out. The one rule for both pipelines (#602, #2554, #8731); which of these calls may give up its
 * caller's frame, and as which instruction, is the pass's decision.
 */
import type { Instr } from "./instructions.js";
import type { LoweredInstr } from "./neutral-instructions.js";

type Return = Extract<Instr, { op: "return" }>;
export type TailCall<I extends LoweredInstr = Instr> = Extract<I, { op: "call" | "call_ref" | "function.call" }>;

export interface TailCallRule<I extends LoweredInstr = Instr> {
  /** Whether a call before `op` is one the pass asks about. */
  readonly leaves: (op: Return) => boolean;
  /** The frame-replacing call for `call`, or undefined where the ordinary call must stay. */
  readonly replace: (call: TailCall<I>) => I | undefined;
  /** Whether a branch to a label whose end is in tail position counts as falling off it: an inlined body returns so. */
  readonly throughBranches?: true;
}

/** The first instruction from `at` that does more than store a value and read the same value back. */
function skipPassthrough(ops: readonly LoweredInstr[], at: number): number {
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
export function replaceTailCalls<I extends LoweredInstr>(
  body: I[],
  atEnd: boolean,
  rule: TailCallRule<I>,
  labels: readonly boolean[] = [],
): I[] {
  const out: LoweredInstr[] = [];
  for (const [i, op] of (body as readonly LoweredInstr[]).entries()) {
    const after = skipPassthrough(body, i + 1);
    const next: LoweredInstr | undefined = body[after];
    const tail =
      next === undefined
        ? atEnd
        : next.op === "return"
          ? rule.leaves(next)
          : next.op === "br" && rule.throughBranches === true && labels[next.depth] === true;
    if (op.op === "call" || op.op === "call_ref" || op.op === "function.call") {
      const replaced = tail ? rule.replace(op as TailCall<I>) : undefined;
      if (replaced) return [...out, replaced] as I[];
      out.push(op);
    } else if (op.op === "if") {
      const arm = (ops: LoweredInstr[]) => replaceTailCalls(ops as I[], tail, rule, [tail, ...labels]);
      out.push({ ...op, then: arm(op.then), ...(op.else && { else: arm(op.else) }) });
    } else if (op.op === "block" || op.op === "loop") {
      // A branch to a loop starts its next round.
      const inner = [tail && op.op === "block", ...labels];
      out.push({ ...op, body: replaceTailCalls(op.body as I[], tail, rule, inner) });
    } else out.push(op);
  }
  return out as I[];
}
