// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a pass asks of a piece of code before it moves the piece into a function of its own. */
import { isLocalAccess, rewriteChildren, walkChildren, walkInstructionDag } from "./instruction-walk.js";
import { SOURCE_POS, type SourcePos } from "./instructions.js";
import type { NeutralInstr } from "./neutral-instructions.js";

/** Whether the arm leaves itself other than by its end or an exception, or holds a handler. */
export function escaped(arm: NeutralInstr[]): boolean {
  const depths = new Map<NeutralInstr[], number>([[arm, 0]]);
  const pending = [arm];
  while (pending.length) {
    const ops = pending.pop()!;
    const depth = depths.get(ops)!;
    for (const op of ops) {
      switch (op.op) {
        case "br":
        case "br_if":
        case "br_on_non_null":
          if (op.depth >= depth) return true;
          break;
        case "br_table":
          if (op.defaultDepth >= depth || op.targets.some((target) => target >= depth)) return true;
          break;
        case "return":
        case "return_call":
        case "return_call_indirect":
        case "function.tail_call":
        case "try_table":
        case "rethrow":
          return true;
      }
      walkChildren(op, (child) => {
        if ((depths.get(child) ?? Infinity) > depth + 1) {
          depths.set(child, depth + 1);
          pending.push(child);
        }
      });
    }
  }
  return false;
}

/** How often the code accesses each local and holds each instruction list. A list held twice counts its content once. */
export interface CodeUses {
  readonly locals: ReadonlyMap<number, number>;
  readonly lists: ReadonlyMap<NeutralInstr[], number>;
}

const count = <K>(counts: Map<K, number>, key: K): unknown => counts.set(key, (counts.get(key) ?? 0) + 1);

export function codeUses(body: NeutralInstr[]): CodeUses {
  const locals = new Map<number, number>();
  const lists = new Map([[body, 1]]);
  walkInstructionDag(body, (op) => {
    if (isLocalAccess(op)) count(locals, op.index);
    walkChildren(op, (child) => count(lists, child));
  });
  return { locals, lists };
}

/** What the arm holds and uses, or undefined where another place of the function holds one of its lists too. */
export function ownUses(arm: NeutralInstr[], body: CodeUses): CodeUses | undefined {
  const own = codeUses(arm);
  for (const [list, holders] of own.lists) if (holders !== body.lists.get(list)) return undefined;
  return own;
}

/** The locals the code uses and writes, and its instructions. */
export function accesses(body: NeutralInstr[]) {
  const used = new Set<number>();
  const written = new Set<number>();
  let size = 0;
  walkInstructionDag(body, (op) => {
    size++;
    if (!isLocalAccess(op)) return;
    used.add(op.index);
    if (op.op !== "local.get") written.add(op.index);
  });
  return { used, written, size };
}

/**
 * The locals that the code reads before it writes them. A straight-line write initializes the rest of its list and
 * the lists below; a write in a child cannot initialize another path.
 */
export function incomingLocals(body: NeutralInstr[]): Set<number> {
  const incoming = new Set<number>();
  const initialized = new Set<number>();
  const frame = (ops: NeutralInstr[]) => ({ ops, offset: 0, writes: [] as number[] });
  const stack = [frame(body)];
  while (stack.length) {
    const current = stack.at(-1)!;
    const op = current.ops[current.offset++];
    if (!op) {
      for (const index of current.writes) initialized.delete(index);
      stack.pop();
      continue;
    }
    if (isLocalAccess(op) && !initialized.has(op.index)) {
      if (op.op === "local.get") incoming.add(op.index);
      else {
        initialized.add(op.index);
        current.writes.push(op.index);
      }
    }
    const children: NeutralInstr[][] = [];
    walkChildren(op, (child) => children.push(child));
    for (let i = children.length - 1; i >= 0; i--) stack.push(frame(children[i]!));
  }
  return incoming;
}

/** Equal for pieces of code with the same instructions, whatever their source positions. */
export const codeKey = (code: unknown): string =>
  JSON.stringify(code, (_, value) => {
    if (typeof value === "bigint") return { bigint: String(value) };
    if (typeof value !== "number" || (Number.isFinite(value) && !Object.is(value, -0))) return value;
    return { number: Object.is(value, -0) ? "-0" : String(value) };
  });

/** Code that several places share comes from none of them; the call at each place keeps the place. */
export const withoutPositions = (ops: readonly NeutralInstr[]): NeutralInstr[] =>
  ops.map((op) => rewriteChildren({ ...op, [SOURCE_POS]: undefined }, withoutPositions));

/** The place that a call standing for the code comes from. */
export function firstPosition(ops: readonly NeutralInstr[]): SourcePos | undefined {
  let position: SourcePos | undefined;
  walkInstructionDag(ops, (op) => void (position ??= op[SOURCE_POS]));
  return position;
}

/** The body with other code in the place of each list that `code` names. Deep nesting does not use up the stack. */
export function replaceLists(body: NeutralInstr[], code: ReadonlyMap<NeutralInstr[], NeutralInstr[]>): NeutralInstr[] {
  const lists = new Map<NeutralInstr[], NeutralInstr[]>();
  const visit = (list: NeutralInstr[]): NeutralInstr[] => {
    let out = code.get(list) ?? lists.get(list);
    if (!out) lists.set(list, (out = []));
    return out;
  };
  const replaced = visit(body);
  for (const [list, out] of lists) for (const op of list) out.push(rewriteChildren(op, visit));
  return replaced;
}
