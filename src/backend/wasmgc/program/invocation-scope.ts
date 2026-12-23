// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import { walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";

/** Recover the native owner's protected expression, including its original operands.
 * `cleared` are the globals its exceptional exit sets to null after the restoration.
 * A branch targeting an enclosing handler would have a different depth after
 * unwrapping. Keep the scope intact unless all branches are internal.
 * (#8731) A partly lifted owner saves a parameter in place of a global. */
export function invocationExpression(
  body: Instr[],
  globals: readonly number[],
  cleared: readonly number[],
): Instr[] | undefined {
  // Match the native owner's save/restore protocol. An unrelated local write
  // before the try can supply an operand inside it, even in a scalar-only module.
  const saved = new Map<string, number>();
  let cursor = 0;
  for (;;) {
    const read = body[cursor];
    if (read?.op !== "global.get" && read?.op !== "local.get") break;
    // A lifted argument vector is an eqref parameter: its save casts it back.
    cursor += read.op === "local.get" && body[cursor + 1]?.op === "ref.cast_null" ? 2 : 1;
    const write = body[cursor++];
    if ((read.op === "global.get" && !globals.includes(read.index)) || write?.op !== "local.set") return;
    const field = `${read.op === "global.get" ? "global.set" : "local.set"} ${read.index}`;
    if (saved.has(field) || [...saved.values()].includes(write.index)) return;
    saved.set(field, write.index);
  }
  if (saved.size !== globals.length) return;
  const boundary = body[cursor++];
  function restores(ops: Instr[]): boolean {
    if (ops.length !== 2 * saved.size) return false;
    const remaining = new Map(saved);
    for (let i = 0; i < ops.length; i += 2) {
      const read = ops[i]!,
        write = ops[i + 1]!;
      if (read.op !== "local.get" || (write.op !== "global.set" && write.op !== "local.set")) return false;
      const field = `${write.op} ${write.index}`;
      if (remaining.get(field) !== read.index) return false;
      remaining.delete(field);
    }
    return true;
  }
  const clears = (ops: Instr[]): boolean =>
    ops.length === 2 * cleared.length &&
    cleared.every((index, i) => {
      const write = ops[2 * i + 1]!;
      return ops[2 * i]!.op === "ref.null.eq" && write.op === "global.set" && write.index === index;
    });
  const returned = body.at(-1);
  if (returned?.op !== "local.get" || !restores(body.slice(cursor, -1))) return;
  if (boundary?.op !== "block") return;

  const inner = boundary.body[0],
    join = boundary.body.at(-1),
    rethrow = boundary.body.at(-2),
    unwinding = boundary.body.slice(1, -2);
  if (
    inner?.op !== "block" ||
    inner.body.length !== 2 ||
    rethrow?.op !== "throw" ||
    join?.op !== "br" ||
    join.depth !== 0 ||
    !restores(unwinding.slice(0, 2 * saved.size)) ||
    !clears(unwinding.slice(2 * saved.size))
  )
    return;
  const [guard, skip] = inner.body;
  if (guard?.op !== "try_table" || skip?.op !== "br" || skip.depth !== 1 || guard.catches.length !== 1) return;
  const clause = guard.catches[0]!;
  if (clause.kind !== "catch" || clause.tagIdx !== rethrow.tagIdx || clause.depth !== 0) return;
  const protectedBody = guard.body;
  const result = protectedBody.at(-1);
  if (result?.op !== "local.set" || !result.nativeInvocationResult || returned.index !== result.index) return;
  const saveLocals = new Set(saved.values());
  if (saveLocals.has(result.index)) return;
  const expression = protectedBody.slice(0, -1);
  const visited = new Map<number, WeakSet<Instr[]>>();
  function closed(ops: Instr[], depth: number): boolean {
    let seen = visited.get(depth);
    if (!seen) visited.set(depth, (seen = new WeakSet()));
    if (seen.has(ops)) return true;
    seen.add(ops);
    return ops.every((op) => {
      if ((op.op === "local.get" || op.op === "local.set" || op.op === "local.tee") && saveLocals.has(op.index))
        return false;
      if (op.op === "return" || op.op === "return_call" || op.op === "return_call_ref") return false;
      if ((op.op === "br" || op.op === "br_if" || op.op === "rethrow") && op.depth >= depth) return false;
      if (op.op === "br_table" && [op.defaultDepth, ...op.targets].some((d) => d >= depth)) return false;
      if (op.op === "try_table" && op.catches.some((c) => c.depth >= depth)) return false;
      let internal = true;
      walkChildren(op, (child) => {
        if (!closed(child, depth + 1)) internal = false;
      });
      return internal;
    });
  }
  return closed(expression, 0) ? expression : undefined;
}

/** For each read or child call compute which incoming fields can still reach it.
 * A preceding write in the same straight-line sequence kills the input. All
 * block exits and handler joins conservatively retain their entry set. */
export function incomingContext(ops: Instr[], globals: readonly number[], visit: (i: Instr, incoming: number) => void) {
  const cache = Array.from({ length: 8 }, () => new WeakSet<Instr[]>());
  function scan(body: Instr[], mask: number): void {
    const seen = cache[mask]!;
    if (seen.has(body)) return;
    seen.add(body);
    for (const i of body) {
      visit(i, mask);
      if (i.op === "global.set") {
        const field = globals.indexOf(i.index);
        if (field >= 0) mask &= ~(1 << field);
      } else walkChildren(i, (child) => scan(child, mask));
    }
  }
  scan(ops, 7);
}

/** Check that no later operation can observe a callee's consumed argument
 * state before its owner exits. A branch may skip later reads; counting them
 * is conservative. Back-edges can reach every read in their loop. */
export function usesAfterCall(ops: Instr[], consumes: (i: Instr) => boolean, reads: (i: Instr) => number): number {
  let unsafe = 0;
  const seen = Array.from({ length: 8 }, () => new WeakMap<Instr[], number>());
  function scan(body: Instr[], after: number): number {
    const memo = seen[after]!,
      cached = memo.get(body);
    if (cached !== undefined) return cached;
    for (let n = body.length - 1; n >= 0; n--) {
      const i = body[n]!;
      if (consumes(i)) unsafe |= after;
      let next = after;
      if (i.op === "loop")
        walkInstructionDag(i.body, (op) => {
          next |= reads(op);
        });
      if (i.op === "try") {
        for (const c of i.catches) next |= scan(c.body, after);
        if (i.catchAll) next |= scan(i.catchAll, after);
      }
      let children = 0;
      walkChildren(i, (child) => {
        children |= scan(child, next);
      });
      after |= reads(i) | children;
    }
    memo.set(body, after);
    return after;
  }
  scan(ops, 0);
  return unsafe;
}

/** Both native readers leave argc=-1 and extras=null after returning. Only
 * accept helpers with these two unconditional literal writes and no calls or
 * early normal exits. A trap cannot resume in a Wasm exception handler. */
export function consumesArguments(body: Instr[], globals: readonly number[]): boolean {
  const resets = new Set<Instr>();
  for (let i = 1; i < body.length; i++) {
    const op = body[i]!,
      value = body[i - 1]!;
    if (op.op !== "global.set") continue;
    if (
      (op.index === globals[1] && value.op === "i32.const" && value.value === -1) ||
      (op.index === globals[2] && value.op === "ref.null")
    )
      resets.add(op);
  }
  if (resets.size !== 2 || new Set([...resets].map((i) => (i.op === "global.set" ? i.index : -1))).size !== 2)
    return false;
  let valid = true;
  const allowed = new Set([
    "global.get",
    "local.get",
    "local.set",
    "local.tee",
    "if",
    "unreachable",
    "drop",
    "ref.null",
    "ref.is_null",
    "ref.as_non_null",
    "struct.get",
    "i32.const",
    "i32.eq",
    "i32.add",
    "f64.convert_i32_s",
  ]);
  walkInstructionDag(body, (i) => {
    if (!resets.has(i) && !allowed.has(i.op)) valid = false;
  });
  return valid;
}
