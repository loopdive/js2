// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9558) A Number that is a small integer stays one: positions and code units are moved by a constant, read from a text
// and used as an index, and (#10054) two of them are added, subtracted and compared, without an f64 in between. Every
// other value takes the code that was there before.
import { i32Const as n } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { CodeEntry, Packed, PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { listRewriter, rowsBetween } from "../../../wasm/physical/packed-lists.js";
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

const SUMS: Partial<Record<NeutralInstr["op"], NeutralInstr>> = {
  "f64.add": { op: "i32.add" },
  "f64.sub": { op: "i32.sub" },
};

const F64_OPERATIONS = new Set(["i32.trunc_sat_f64_s", ...Object.keys(COMPARISONS), ...Object.keys(SUMS)]);

/** What the f64 of `undefined` is made of. */
const HOLE = new Set<string>(["i64.const", "f64.reinterpret_i64", "f64.const"]);

interface Use {
  /** The last row of the use. */
  readonly last: number;
  /** What a small integer takes instead, which starts with it as an i32. */
  readonly small: () => readonly CodeEntry[];
  readonly result: "i32" | "anyref";
  /** The row that loads the second operand, which must be a small integer, too: it is the i32 after the first. */
  readonly second?: number;
}

/** `number` is a row that loads a small integer. */
const integerOf = (number: number): CodeEntry[] => [
  number,
  { op: "object.as", type: SMALL_INTEGER },
  { op: "integer.unbox" },
];
const isSmall = (number: number): CodeEntry[] => [number, { op: "object.is", type: SMALL_INTEGER }];

/** What a list does with f64s. The searches end in front of the row `end`, where the list does. */
function usesOf(code: PackedCode, native: NumericProjection) {
  const isAt = (
    row: number,
    end: number,
    ...what: Parameters<PackedCode["is"]> extends [number, ...infer R] ? R : never
  ) => row < end && code.is(row, ...what);

  /** The comparison or boxed sum at `row` whose second f64 is, as an i32, what `operand` loads. */
  function operationAt(row: number, end: number, operand: readonly CodeEntry[]): Use | undefined {
    if (row >= end) return;
    const name = code.name(row) as NeutralInstr["op"];
    const compare = COMPARISONS[name];
    if (compare) return { last: row, small: () => [...operand, compare], result: "i32" };
    const sum = SUMS[name];
    if (sum && native.isBox(row + 1, end))
      return { last: row + 1, small: () => [...operand, sum, native.boxSignedI32()], result: "anyref" };
  }

  /** What the code at `row` does with an f64: an index, or a comparison or boxed sum with a constant or a Number. */
  function useOf(row: number, end: number): Use | undefined {
    if (isAt(row, end, "i32.trunc_sat_f64_s")) return { last: row, small: () => [], result: "i32" };
    if (isAt(row, end, "f64.const")) {
      const value = code.operand(row, 0) as number;
      const isSmallConstant = Number.isInteger(value) && Math.abs(value) <= MAX_CONSTANT;
      return isSmallConstant ? operationAt(row + 1, end, [n(value | 0)]) : undefined;
    }
    if (!isAt(row, end, "local.get")) return;
    const read = lastOfRead(row, end);
    const use = read === undefined ? undefined : operationAt(read + 1, end, integerOf(row));
    return use && { ...use, second: row };
  }

  /** The row where the f64 of the Number, or (#9115) of `undefined`, in the local that `row` loads is complete. */
  function lastOfRead(row: number, end: number): number | undefined {
    if (native.isUnbox(row + 1, end)) return row + 1;
    const isTested = row + 1 < end && native.isPrimitiveTest(row + 1) && !native.isNumber(row + 1, end);
    if (isTested && isAt(row + 2, end, "if") && readsUndefined(row + 2, code.word(row, 0))) return row + 2;
    return native.conversion(row, end, code.word(row, 0))?.row;
  }

  /**
   * Whether the `if` at `row` is a constant or else the f64 of `local`. A small integer is no other primitive. Only
   * constants can move under the test for one without a look at labels.
   */
  function readsUndefined(row: number, local: number): boolean {
    const [then, otherwise] = code.nestedIn(row) as Iterable<number>;
    if (otherwise === undefined || !code.rowsOf(then!).every((at) => HOLE.has(code.name(at)))) return false;
    const [first, last] = [code.start(otherwise), code.end(otherwise)];
    if (!isAt(first, last, "local.get", local) || !native.isUnbox(first + 1, last)) return false;
    const quiets =
      isAt(first + 2, last, "f64.const") &&
      Object.is(code.operand(first + 2, 0), -0) &&
      isAt(first + 3, last, "f64.add");
    return last === first + (quiets ? 4 : 2);
  }

  /** The use under a test of the Number that `row` loads, or of it and a second one. */
  function guardedUse(row: number, end: number): Use | undefined {
    if (!native.isNumber(row + 1, end)) return;
    const testsSecond = native.isNumber(row + 3, end) && isAt(row + 4, end, "i32.and");
    const branch = testsSecond ? row + 5 : row + 2;
    if (!isAt(branch, end, "if")) return;
    const then = code.nestedIn(branch)[0]!;
    const [first, last] = [code.start(then), code.end(then)];
    if (!isAt(first, last, "local.get", code.word(row, 0))) return;
    const use = useOfLocal(first, last);
    const guards = !testsSecond || (use?.second !== undefined && code.sameLocal(row + 2, use.second));
    return guards && use?.last === last - 1 ? { ...use, last: branch } : undefined;
  }

  /** The use of the Number in the local that `row` loads. */
  function useOfLocal(row: number, end: number): Use | undefined {
    if (!isAt(row, end, "local.get")) return;
    // `local + 1`, `local === 1` and `local + other` of any values come to the f64s only where they are Numbers.
    const guarded = guardedUse(row, end);
    if (guarded) return guarded;
    const read = lastOfRead(row, end);
    if (read === undefined) return;
    const kept = read + 1;
    if (!isAt(kept, end, "local.set") || !isAt(kept + 1, end, "local.get", code.word(kept, 0))) return useOf(kept, end);
    // The f64 waits in a local while the second operand, which may be an object, becomes a Number.
    const use = useOf(kept + 2, end);
    return use && { ...use, small: () => [{ op: "f64.convert_i32_s" }, kept, ...integerOf(row), ...use.small()] };
  }
  return useOfLocal;
}

/** Gives a list a shorter way for small integers wherever {@link usesOf} or a code unit allows it. */
function smallIntegerRewriter(code: PackedCode, native: NumericProjection) {
  const useOfLocal = usesOf(code, native);
  // An f64 becomes an index, meets a constant or another in a sum or comparison, or comes from a code unit.
  const sought = (row: number) => F64_OPERATIONS.has(code.name(row)) || native.isCodeUnitAt(row);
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
      const use = useOfLocal(row, end);
      if (!use) {
        out.push(code.withNested(row, child));
        continue;
      }
      // The matched code itself stays as it is: a second test in it would never find a small integer.
      const general = rowsBetween(row, use.last + 1).map((at) =>
        code.withNested(at, (inner, arm) => (arm === 0 ? inner : child(inner))),
      );
      out.push(
        ...isSmall(row),
        ...(use.second === undefined ? [] : [...isSmall(use.second), { op: "i32.and" } as const]),
        {
          of: { op: "if", blockType: { kind: "val", type: { kind: use.result } }, then: [], else: [] },
          nested: [code.add([...integerOf(row), ...use.small()]), code.add(general)],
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
