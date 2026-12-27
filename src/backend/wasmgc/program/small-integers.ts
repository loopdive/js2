// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9558) A Number that is a small integer stays one: positions and code units are moved by a constant, read from a text
// and used as an index without becoming an f64 in between. Every other value takes the code that was there before.
import { i32Const as n } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { CodeEntry, Packed, PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { listRewriter, withNested } from "../../../wasm/physical/packed-lists.js";
import { numericProjection, type NumericProjection } from "./number-projection.js";

/** The sum of a small integer and a constant stays far within an i32. */
const MAX_CONSTANT = 0x3fffffff;

const COMPARISONS: Partial<Record<NeutralInstr["op"], NeutralInstr>> = {
  "f64.eq": { op: "i32.eq" },
  "f64.ne": { op: "i32.ne" },
  "f64.lt": { op: "i32.lt_s" },
  "f64.le": { op: "i32.le_s" },
  "f64.gt": { op: "i32.gt_s" },
  "f64.ge": { op: "i32.ge_s" },
};

interface Use {
  /** The last row of the use. */
  readonly last: number;
  /** What a small integer takes instead, which starts with it as an i32. */
  readonly small: () => readonly NeutralInstr[];
  readonly result: "i32" | "anyref";
}

/** What the code at `row` does with an f64: an index, a comparison with a constant, or a sum with one as a value. */
function useOf(code: PackedCode, row: number, end: number, native: NumericProjection): Use | undefined {
  if (row >= end) return;
  if (code.is(row, "i32.trunc_sat_f64_s")) return { last: row, small: () => [], result: "i32" };
  if (!code.is(row, "f64.const") || row + 1 >= end) return;
  const value = code.operand(row, 0) as number;
  if (!Number.isInteger(value) || Math.abs(value) > MAX_CONSTANT) return;
  const constant = n(value | 0);
  const op = code.name(row + 1);
  const compare = COMPARISONS[op as NeutralInstr["op"]];
  if (compare) return { last: row + 1, small: () => [constant, compare], result: "i32" };
  if ((op !== "f64.add" && op !== "f64.sub") || !native.isBox(row + 2, end)) return;
  const small = () => [constant, { op: op === "f64.add" ? "i32.add" : "i32.sub" } as const, native.boxSignedI32()];
  return { last: row + 2, small, result: "anyref" };
}

/** The use of the Number in the local that `row` loads. */
function useOfLocal(code: PackedCode, row: number, end: number, native: NumericProjection): Use | undefined {
  if (row >= end || !code.is(row, "local.get")) return;
  const local = code.word(row, 0);
  // `local + 1` and `local === 1` of any value come to the f64 only where `local` is a Number.
  if (native.isNumber(row + 1, end) && row + 2 < end && code.is(row + 2, "if")) {
    const then = code.nestedIn(row + 2)[0]!;
    const first = code.start(then);
    const use =
      !code.isEmpty(then) && code.is(first, "local.get", local) && useOfLocal(code, first, code.end(then), native);
    if (use && use.last === code.end(then) - 1) return { ...use, last: row + 2 };
  }
  const read = native.isUnbox(row + 1, end) ? row + 1 : native.conversion(row, end, local)?.row;
  return read === undefined ? undefined : useOf(code, read + 1, end, native);
}

/** Gives a list a shorter way for small integers wherever {@link useOf} or a code unit allows it. */
function smallIntegerRewriter(code: PackedCode, native: NumericProjection) {
  // An f64 becomes an index, meets a constant, or comes from a code unit.
  const sought = (row: number) =>
    code.is(row, "i32.trunc_sat_f64_s") || code.is(row, "f64.const") || native.isCodeUnitAt(row);
  return listRewriter(code, sought, (list, child) => {
    const out: CodeEntry[] = [];
    const end = code.end(list);
    for (let row = code.start(list); row < end; row++) {
      const toInteger = row + 1 < end && code.is(row + 1, "i32.trunc_sat_f64_s");
      if (native.isCodeUnitAt(row) && (toInteger || native.isBox(row + 1, end))) {
        out.push(native.codeUnitAs(toInteger ? "integer" : "box"));
        row++;
        continue;
      }
      if (toInteger && code.is(row, "f64.convert_i32_s")) {
        row++;
        continue;
      }
      const use = useOfLocal(code, row, end, native);
      if (!use) {
        out.push(withNested(code, row, child));
        continue;
      }
      const small = [
        row,
        { op: "object.as", type: SMALL_INTEGER },
        { op: "integer.unbox" },
        ...use.small(),
      ] satisfies CodeEntry[];
      // The matched code itself stays as it is: a second test in it would never find a small integer.
      const general = Array.from({ length: use.last - row + 1 }, (_, at) =>
        withNested(code, row + at, (inner, arm) => (arm === 0 ? inner : child(inner))),
      );
      out.push(
        row,
        { op: "object.is", type: SMALL_INTEGER },
        {
          of: { op: "if", blockType: { kind: "val", type: { kind: use.result } }, then: [], else: [] },
          nested: [code.add(small), code.add(general)],
        },
      );
      row = use.last;
    }
    return out;
  });
}

export function keepSmallIntegers<M extends PhysicalModuleStorage<NeutralInstr>>(
  original: Pick<PackedStorage, "types">,
  closed: Packed<M>,
): Packed<M> {
  const native = numericProjection(original, closed);
  if (!native?.canBox) return closed;
  const rewrite = smallIntegerRewriter(closed.code, native);
  return native.finish(
    closed.functions.map((fn) => (native.readsNumbers(fn.list) ? { ...fn, list: rewrite(fn.list) } : fn)),
  );
}
