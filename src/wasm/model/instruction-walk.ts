// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Shared utility for recursively walking Wasm instruction trees.
 *
 * Many passes need to visit every instruction in a body, recursing into
 * block/loop/if/try sub-bodies. This module provides a single implementation
 * so callers don't each duplicate the recursion logic.
 */
import type { CatchClause, Instr } from "./instructions.js";
import type { NeutralInstr } from "./neutral-instructions.js";

/** What a body is written in. Both have the same nesting. */
export type AnyInstr = Instr | NeutralInstr;

/**
 * Walk all instructions in `instrs`, calling `visitor` on each one.
 * Automatically descends into nested blocks: body, then, else, catches, catchAll.
 *
 * Implemented iteratively with an explicit frame stack so the JS call stack
 * depth is O(1) regardless of Wasm block nesting. This matters because the
 * walker runs synchronously inside already-deep codegen frames (via
 * flushLateImportShifts → shiftLateImportIndices), and recursive composition
 * with the compile stack tripped V8 stack limits under tight CI cgroup
 * budgets. Pre-order semantics preserved: visit(instr) fires before recursion
 * into its children, and siblings are visited in source order.
 */
function walkInstructionArrays<I extends AnyInstr>(
  instrs: readonly I[],
  visitor: (instr: I) => void,
  visitedArrays: WeakSet<readonly I[]> | undefined,
): void {
  const stack: { arr: readonly I[]; i: number }[] = [{ arr: instrs, i: 0 }];
  const children: I[][] = [];
  const collect = (child: I[]) => void children.push(child);
  visitedArrays?.add(instrs);
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    if (top.i >= top.arr.length) {
      stack.pop();
      continue;
    }
    const instr = top.arr[top.i++]!;
    visitor(instr);
    walkChildren(instr, collect);
    for (let child = children.pop(); child; child = children.pop()) {
      if (visitedArrays?.has(child)) continue;
      visitedArrays?.add(child);
      stack.push({ arr: child, i: 0 });
    }
  }
}

export function walkInstructions<I extends AnyInstr>(instrs: readonly I[], visitor: (instr: I) => void): void {
  walkInstructionArrays(instrs, visitor, undefined);
}

/**
 * Walk finalized instruction IR as a graph, visiting each physical child
 * array once. Use this for whole-module analysis/finalization: helper bodies
 * and rewrite arms may be shared by multiple parents, and an edge-based walk
 * can otherwise become exponential. The ordinary tree walker remains
 * available for consumers whose result intentionally depends on occurrences.
 */
export function walkInstructionDag<I extends AnyInstr>(
  instrs: readonly I[],
  visitor: (instr: I) => void,
  visitedArrays = new WeakSet<readonly I[]>(),
): void {
  if (visitedArrays.has(instrs)) return;
  walkInstructionArrays(instrs, visitor, visitedArrays);
}

/**
 * Invoke `fn` on every nested instruction array (body, then, else, catches, catchAll)
 * found on a single instruction. Does NOT recurse -- the caller is responsible for
 * driving recursion (e.g. by calling walkChildren again inside fn).
 */
export function walkChildren<I extends AnyInstr>(instr: I, fn: (children: I[]) => void): void {
  const op: AnyInstr = instr;
  const child = fn as (children: AnyInstr[]) => void;
  switch (op.op) {
    case "block":
    case "loop":
    case "try_table":
    case "sequence.scan":
      child(op.body);
      return;
    case "if":
      child(op.then);
      if (op.else) child(op.else);
      return;
    case "try":
      child(op.body);
      for (const { body } of op.catches) child(body);
      if (op.catchAll) child(op.catchAll);
      return;
    default:
      op satisfies LeafInstr;
  }
}

/** Whether a call gives up its caller's frame: nothing of the caller runs behind it. */
export const isTailCall = (op: NeutralInstr): boolean => op.op === "return_call" || op.op === "function.tail_call";

/** local.get, local.set and local.tee: the instructions that name a local by index. */
export function isLocalAccess<I extends AnyInstr>(
  op: I,
): op is Extract<I, { op: "local.get" | "local.set" | "local.tee" }> {
  return op.op === "local.get" || op.op === "local.set" || op.op === "local.tee";
}

/** The kinds of `I` that hold nested instruction lists. */
type NestingOp<I extends AnyInstr> = I extends AnyInstr
  ? [Extract<I[keyof I], AnyInstr[] | CatchClause[]>] extends [never]
    ? never
    : I["op"]
  : never;
/** A new kind with nested lists fails to type-check where a `switch` over the nesting kinds ends with this. */
type LeafInstr = { op: Exclude<AnyInstr["op"], NestingOp<AnyInstr>> };

/** Map the immediate instruction buffers without changing the producer. */
export function rewriteChildren<I extends AnyInstr>(op: I, rewrite: (instructions: I[]) => I[]): I {
  const child = rewrite as unknown as (body: AnyInstr[]) => (Instr & NeutralInstr)[];
  const instr: AnyInstr = op;
  switch (instr.op) {
    case "block":
    case "loop":
    case "try_table":
    case "sequence.scan":
      return { ...op, body: child(instr.body) };
    case "if":
      return { ...op, then: child(instr.then), ...(instr.else && { else: child(instr.else) }) };
    case "try":
      return {
        ...op,
        body: child(instr.body),
        catches: instr.catches.map((entry) => ({ ...entry, body: child(entry.body) })),
        ...(instr.catchAll && { catchAll: child(instr.catchAll) }),
      };
    default:
      instr satisfies LeafInstr;
      return op;
  }
}
