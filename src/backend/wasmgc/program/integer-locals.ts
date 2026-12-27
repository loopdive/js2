// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9614, #9673) A local that holds an f64 although an i32 says the same: one that is read only as an index or only by bitwise
// operations, and one that gets nothing but small constants, such as the length of a character.
import { i32Const as n, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { atPosition } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { CodeEntry, PackedCode, PackedFunction } from "../../../wasm/physical/packed-code.js";
import { listRewriter, rowsBetween } from "../../../wasm/physical/packed-lists.js";
import { int32CoercionEnd } from "../lowering/wasm-int32-coercion.js";

type If = Extract<NeutralInstr, { op: "if" }>;

/** The sum of a small integer and a constant stays far within an i32. */
const MAX_CONSTANT = 0x3fffffff;
const I32 = { kind: "val", type: { kind: "i32" } } as const;

export function isSmallConstant(code: PackedCode, row: number): boolean {
  if (!code.is(row, "f64.const")) return false;
  const value = code.operand(row, 0) as number;
  return !Object.is(value, -0) && Number.isInteger(value) && Math.abs(value) <= MAX_CONSTANT;
}

/** Whether the last row before `end` leaves an f64 that is one of some small constants. */
function endsInChoice(code: PackedCode, start: number, end: number): boolean {
  const row = end - 1;
  if (row < start) return false;
  if (isSmallConstant(code, row)) return true;
  const part = code.part(row);
  if (part?.op !== "if" || part.blockType.kind !== "val" || part.blockType.type.kind !== "f64") return false;
  const arms = code.nestedIn(row);
  return arms.length === 2 && arms.every((arm) => endsInChoice(code, code.start(arm), code.end(arm)));
}

/** The choice in `row`, with `arms` as its arms where it has some, as an i32. */
function asInteger(code: PackedCode, row: number, arms: readonly number[]): CodeEntry {
  if (!code.is(row, "if")) return n(code.operand(row, 0) as number);
  const branch: NeutralInstr = { ...(code.part(row) as If), blockType: I32 };
  const nested = arms.map((list) => {
    const last = code.end(list) - 1;
    return code.add([...rowsBetween(code.start(list), last), asInteger(code, last, Array.from(code.nestedIn(last)))]);
  });
  return { of: atPosition(branch, code.position(row)), nested };
}

/** Whether `row` begins `local.set x; local.get x` at the end of an arm whose value goes to `x`: the pair does nothing. */
const isIdlePair = (code: PackedCode, row: number, end: number, target: number | undefined): boolean =>
  target !== undefined && row === end - 2 && code.is(row, "local.set", target) && code.is(row + 1, "local.get", target);

/** The local that the value of the arms of `row` goes to. */
function targetOf(code: PackedCode, row: number, end: number, target: number | undefined): number | undefined {
  if (!code.is(row, "if")) return;
  if (row + 1 === end) return target;
  return code.is(row + 1, "local.set") ? code.word(row + 1, 0) : undefined;
}

/** The last row of what turns the f64 before `row` into an i32: an index, or the operand of a bitwise operation. */
export const conversionEnd = (code: PackedCode, row: number, end: number): number | undefined =>
  row < end && code.is(row, "i32.trunc_sat_f64_s") ? row : int32CoercionEnd(code, row, end);

/** The f64 locals of `fn` that an i32 can replace. */
function integerCandidates(code: PackedCode, fn: PackedFunction, params: number) {
  const f64s = new Set(fn.locals.flatMap(({ type }, i) => (type.kind === "f64" ? [params + i] : [])));
  /** The rows of the conversion that all reads of a local go through. */
  const conversions = new Map<number, readonly number[]>();
  const converted = new Set(f64s);
  const choices = new Set(f64s);
  const visits = new Map<number, number>();
  const exclude = (local: number) => {
    converted.delete(local);
    choices.delete(local);
  };
  const visit = (list: number, target: number | undefined): void => {
    // A body in two places can have two targets.
    const before = visits.get(list) ?? 0;
    if (before > 1) return;
    visits.set(list, before + 1);
    const [start, end] = [code.start(list), code.end(list)];
    for (let row = start; row < end; row++) {
      if (!before && isIdlePair(code, row, end, target)) break;
      if (code.isLocalAccess(row)) {
        const local = code.word(row, 0);
        if (before || code.is(row, "local.tee")) exclude(local);
        if (code.is(row, "local.set") && !endsInChoice(code, start, row)) choices.delete(local);
        if (code.is(row, "local.get") && converted.has(local)) {
          const last = conversionEnd(code, row + 1, end);
          const known = conversions.get(local);
          if (last !== undefined && (!known || code.name(known[0]!) === code.name(row + 1)))
            conversions.set(local, rowsBetween(row + 1, last + 1));
          else converted.delete(local);
        }
        continue;
      }
      for (const inner of code.nestedIn(row)) visit(inner, targetOf(code, row, end, target));
    }
  };
  if (f64s.size) visit(fn.list, undefined);
  for (const local of conversions.keys()) if (!converted.has(local) || choices.has(local)) conversions.delete(local);
  return { conversions, choices };
}

/** `fn` without the f64 locals that only pass a value on: `local.set x; local.get x`, with no other read of `x`. */
function withoutRelays(code: PackedCode, fn: PackedFunction, params: number): PackedFunction {
  const reads = new Map<number, number>();
  code.walk(fn.list, (row) => {
    if (!code.is(row, "local.get")) return;
    const local = code.word(row, 0);
    if (fn.locals[local - params]?.type.kind === "f64") reads.set(local, (reads.get(local) ?? 0) + 1);
  });
  /** Whether a value is written at `row` and read behind it for the only time. */
  const relays = (row: number, end: number): boolean => {
    if (row + 1 >= end || !code.is(row, "local.set")) return false;
    const local = code.word(row, 0);
    return reads.get(local) === 1 && code.is(row + 1, "local.get", local);
  };
  if (!reads.size) return fn;
  const rewrite = listRewriter(
    code,
    (row) => code.is(row, "local.set"),
    (list, child) => {
      const [start, end] = [code.start(list), code.end(list)];
      return rowsBetween(start, end).flatMap((row) =>
        relays(row, end) || (row > start && relays(row - 1, end)) ? [] : [code.withNested(row, child)],
      );
    },
  );
  return { ...fn, list: rewrite(fn.list) };
}

/** `choices` are the locals that hold one of some small constants, now as an i32. */
export function integerLocals(
  code: PackedCode,
  source: PackedFunction,
  params: number,
): { readonly fn: PackedFunction; readonly choices: ReadonlySet<number> } {
  const fn = withoutRelays(code, source, params);
  const { conversions, choices } = integerCandidates(code, fn, params);
  if (!conversions.size && !choices.size) return { fn, choices };
  const isInteger = (local: number) => conversions.has(local) || choices.has(local);
  const rewritten = new Map<number, number>();
  const rewrite = (list: number, target: number | undefined): number => {
    const known = rewritten.get(list);
    if (known !== undefined) return known;
    const out: CodeEntry[] = [];
    const end = code.end(list);
    for (let row = code.start(list); row < end; row++) {
      const local = code.isLocalAccess(row) ? code.word(row, 0) : undefined;
      const inner = (arm: number) => rewrite(arm, targetOf(code, row, end, target));
      if (target !== undefined && isInteger(target) && isIdlePair(code, row, end, target)) break;
      const isChoice = row + 1 < end && code.is(row + 1, "local.set") && choices.has(code.word(row + 1, 0));
      if (isChoice) {
        out.push(asInteger(code, row, Array.from(code.nestedIn(row)).map(inner)));
      } else if (local === undefined || !isInteger(local)) {
        out.push(code.withNested(row, inner));
      } else if (code.is(row, "local.set")) {
        out.push(...(conversions.get(local) ?? []), row);
      } else {
        out.push(get(local));
        const last = conversionEnd(code, row + 1, end);
        if (last === undefined) out.push({ op: "f64.convert_i32_s" });
        else row = last;
      }
    }
    const result = code.add(out);
    rewritten.set(list, result);
    return result;
  };
  const locals = fn.locals.map((local, i) => (isInteger(params + i) ? { ...local, type: I32.type } : local));
  return { fn: { ...fn, locals, list: rewrite(fn.list, undefined) }, choices };
}
