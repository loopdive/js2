// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Shared utility for recursively walking Wasm instruction trees.
 *
 * Many passes need to visit every instruction in a body, recursing into
 * block/loop/if/try sub-bodies. This module provides a single implementation
 * so callers don't each duplicate the recursion logic.
 */
import { type CatchClause, type Instr, SOURCE_POS } from "./instructions.js";
import type { LoweredInstr, NeutralInstr } from "./neutral-instructions.js";

/** What a body is written in. All have the same nesting. */
export type AnyInstr = Instr | NeutralInstr | LoweredInstr;

/** The arrays a walk has seen. A `Set` where the walk ends with the call: a `WeakSet` costs the garbage collector more. */
type VisitedArrays<I> = { has(instrs: readonly I[]): boolean; add(instrs: readonly I[]): unknown };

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
  visitedArrays: VisitedArrays<I> | undefined,
): void {
  const parents: { arr: readonly I[]; i: number }[] = [];
  const children: I[][] = [];
  const collect = (child: I[]) => void children.push(child);
  visitedArrays?.add(instrs);
  let arr = instrs;
  let i = 0;
  for (;;) {
    while (i < arr.length) {
      const instr = arr[i++]!;
      visitor(instr);
      walkChildren(instr, collect);
      if (!children.length) continue;
      parents.push({ arr, i });
      for (let child = children.pop(); child; child = children.pop()) {
        if (visitedArrays?.has(child)) continue;
        visitedArrays?.add(child);
        parents.push({ arr: child, i: 0 });
      }
      ({ arr, i } = parents.pop()!);
    }
    const parent = parents.pop();
    if (!parent) return;
    ({ arr, i } = parent);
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
  visitedArrays: VisitedArrays<I> = new Set<readonly I[]>(),
): void {
  if (visitedArrays.has(instrs)) return;
  walkInstructionArrays(instrs, visitor, visitedArrays);
}

/**
 * Distinguish a single encoded occurrence from repeated ones. The encoder
 * copies a shared array at every use, so a second visit must reach all its
 * descendants. Saturating each array at two keeps the walk linear. The same
 * instruction in different arrays still reaches the visitor at each site.
 */
export function walkInstructionMultiplicity<I extends AnyInstr>(
  roots: readonly (readonly I[])[],
  visitor?: (instr: I) => void,
): ReadonlyMap<readonly I[], 1 | 2> {
  const visits = new Map<readonly I[], 1 | 2>();
  const pending = [...roots];
  const enqueue = (child: I[]) => void pending.push(child);
  while (pending.length) {
    const ops = pending.pop()!;
    const seen = visits.get(ops);
    if (seen === 2) continue;
    visits.set(ops, seen === 1 ? 2 : 1);
    for (const op of ops) {
      walkChildren(op, enqueue);
      visitor?.(op);
    }
  }
  return visits;
}

/** Whether `test` holds for an instruction of the graph. */
export function someInstruction<I extends AnyInstr>(instrs: readonly I[], test: (instr: I) => boolean): boolean {
  let found = false;
  walkInstructionDag(instrs, (instr) => {
    found ||= test(instr);
  });
  return found;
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
export const isTailCall = (op: NeutralInstr): boolean =>
  op.op === "return_call" || op.op === "return_call_indirect" || op.op === "function.tail_call";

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

/** `next`, or `list` itself where both hold the same elements. `next` must be complete. */
export function keptList<T>(list: T[], next: T[]): T[] {
  if (next.length !== list.length) return next;
  for (let at = 0; at < list.length; at++) if (next[at] !== list[at]) return next;
  return list;
}

/** `fn` with the body `next`: `fn` itself where that holds the same instructions. */
export function withBody<F extends { body: AnyInstr[] }>(fn: F, next: F["body"]): F {
  const body = keptList(fn.body, next);
  return body === fn.body ? fn : { ...fn, body };
}

/** Whether instructions of this kind hold nested lists. Most do not, and a pass asks for each of them. */
export function nests({ op }: AnyInstr): boolean {
  switch (op) {
    case "block":
    case "loop":
    case "if":
    case "try":
    case "try_table":
    case "sequence.scan":
      return true;
    default:
      op satisfies LeafInstr["op"];
      return false;
  }
}

/** Map the immediate instruction buffers without changing the producer. An instruction whose buffers stay is itself.
 * `rewrite` must give back finished buffers: a pass that fills them later needs `replaceChildren`. */
export function rewriteChildren<I extends AnyInstr>(op: I, rewrite: (instructions: I[]) => I[]): I {
  if (!nests(op)) return op;
  let kept = true;
  const next = replaceChildren(op, (body) => {
    const mapped = keptList(body, rewrite(body));
    if (mapped !== body) kept = false;
    return mapped;
  });
  return kept ? op : next;
}

/**
 * `op` with what `replace` makes of each immediate instruction buffer. It is a new instruction even where the buffers
 * hold what they held: for a pass that gives a shared buffer one version for each place it is in, or fills it later.
 */
export function replaceChildren<I extends AnyInstr>(op: I, replace: (instructions: I[]) => I[]): I {
  const child = replace as unknown as (body: AnyInstr[]) => (Instr & NeutralInstr)[];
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

/** Code for several places to share, which comes from none of them: new instructions without a position. */
export const withoutOrigin = (ops: readonly NeutralInstr[]): NeutralInstr[] =>
  ops.map((op) => rewriteChildren({ ...op, [SOURCE_POS]: undefined }, withoutOrigin));

/** A text that is equal for code with the same instructions, whatever their source positions. */
export const codeText = (code: unknown): string =>
  JSON.stringify(code, (_, value) => {
    if (typeof value === "bigint") return { bigint: String(value) };
    if (typeof value !== "number" || (Number.isFinite(value) && !Object.is(value, -0))) return value;
    return { number: Object.is(value, -0) ? "-0" : String(value) };
  });
