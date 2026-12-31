// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9558) A Number that is a small integer stays one: positions and code units are moved by a constant, read from a text
// and used as an index, and (#10054) two of them are added, subtracted and compared, without an f64 in between. Every
// other value takes the code that was there before.
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { atPosition } from "../../../wasm/model/instructions.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type {
  CodeEntry,
  Packed,
  PackedCode,
  PackedFunction,
  PackedStorage,
} from "../../../wasm/physical/packed-code.js";
import { listRewriter, rowsBetween } from "../../../wasm/physical/packed-lists.js";
import { switchKey } from "./i32-switch-calls.js";
import { conversionEnd, integerLocals, isSmallConstant } from "./integer-locals.js";
import { numericProjection, type NumericProjection } from "./number-projection.js";

type If = Extract<NeutralInstr, { op: "if" }>;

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

/** An f64 becomes an index or an i32, meets a constant or another in a sum or comparison, or comes from an integer. */
const F64_OPERATIONS = new Set<string>([
  ...["i32.trunc_sat_f64_s", "f64.const", "f64.convert_i32_s"],
  ...Object.keys(COMPARISONS),
  ...Object.keys(SUMS),
]);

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

/** `number` loads a small integer. */
const integerOf = (number: CodeEntry): CodeEntry[] => [
  number,
  { op: "object.as", type: SMALL_INTEGER },
  { op: "integer.unbox" },
];
const isSmall = (number: CodeEntry): CodeEntry[] => [number, { op: "object.is", type: SMALL_INTEGER }];
const resultType = ({ result }: Use) => ({ kind: "val", type: { kind: result } }) as const;

/**
 * What a list does with f64s. The searches end in front of the row `end`, where the list does. `choices` are the i32 locals
 * that only have small constants ({@link integerLocals}).
 */
function usesOf(code: PackedCode, native: NumericProjection, choices: ReadonlySet<number>) {
  const isAt = (row: number, end: number, op: NeutralInstr["op"], word?: number) => row < end && code.is(row, op, word);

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

  /** The integer that the code at `row` loads as an f64, if it is certain to be small. */
  function smallOperand(row: number, end: number): { readonly last: number; readonly load: CodeEntry } | undefined {
    if (row < end && isSmallConstant(code, row)) return { last: row, load: n(code.operand(row, 0) as number) };
    const isChoice = isAt(row, end, "local.get") && choices.has(code.word(row, 0));
    if (isChoice && isAt(row + 1, end, "f64.convert_i32_s")) return { last: row + 1, load: row };
  }

  /** The use at `row` that takes an f64 for the i32 it is, where it is one. */
  function integerUse(row: number, end: number): Use | undefined {
    const last = conversionEnd(code, row, end);
    if (last !== undefined) return { last, small: () => [], result: "i32" };
    const key = switchKey(code, row, end);
    if (!key) return;
    const { number, integer } = key;
    const small = () => [tee(integer), get(integer), { op: "f64.convert_i32_s" } as const, set(number)];
    return { last: key.last, small, result: "i32" };
  }

  /**
   * What the code at `row` does with an f64: an index, a bitwise operation, the key of a `switch`, or a comparison or
   * boxed sum with a small integer or a Number.
   */
  function useOf(row: number, end: number): Use | undefined {
    const integer = integerUse(row, end);
    if (integer) return integer;
    const operand = smallOperand(row, end);
    if (operand) return operationAt(operand.last + 1, end, [operand.load]);
    if (!isAt(row, end, "local.get")) return;
    const read = lastOfRead(row, end);
    const use = read === undefined ? undefined : operationAt(read + 1, end, integerOf(row));
    return use && { ...use, second: row };
  }

  /** The row where the f64 of the Number, or (#9115) of `undefined`, in the local that `row` loads is complete. */
  function lastOfRead(row: number, end: number): number | undefined {
    if (native.isUnbox(row + 1, end)) return row + 1;
    if (optionalRead(row, end) !== undefined) return row + 2;
    return native.conversion(row, end, code.word(row, 0))?.row;
  }

  /** The constant for another primitive or the number in this local. Keep a quieting add on doubles. */
  function optionalRead(row: number, end: number): "number" | "quiet" | undefined {
    if (!isAt(row + 2, end, "if") || !native.isPrimitiveTest(row + 1) || native.isNumber(row + 1, end)) return;
    const [then, otherwise] = code.nestedIn(row + 2) as Iterable<number>;
    if (otherwise === undefined || !code.rowsOf(then!).every((at) => HOLE.has(code.name(at)))) return;
    const [first, last] = [code.start(otherwise), code.end(otherwise)];
    if (!isAt(first, last, "local.get", code.word(row, 0)) || !native.isUnbox(first + 1, last)) return;
    if (last === first + 2) return "number";
    if (
      last === first + 4 &&
      code.is(first + 2, "f64.const") &&
      Object.is(code.operand(first + 2, 0), -0) &&
      code.is(first + 3, "f64.add")
    )
      return "quiet";
  }

  /** For either Number carrier, return before the primitive test and general conversion. */
  function numberReturn(row: number, end: number) {
    if (!isAt(row, end, "local.get") || !isAt(row + 3, end, "return")) return;
    const read = optionalRead(row, end);
    if (read) return native.returnNumber(code.word(row, 0), read);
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
    const direct = useOf(kept, end);
    const waits = isAt(kept, end, "local.set") && isAt(kept + 1, end, "local.get", code.word(kept, 0));
    if (direct || !waits) return direct;
    // The f64 waits in a local while the second operand, which may be an object, becomes a Number.
    const use = useOf(kept + 2, end);
    return use && { ...use, small: () => [{ op: "f64.convert_i32_s" }, kept, ...integerOf(row), ...use.small()] };
  }

  /**
   * The branch at `row` that reads a small integer as an f64, with the use of the f64 taken into its arms. It tests that
   * one integer, so a use with a second Number is none here. `child` tells what became of a nested list.
   */
  function branchWithUse(row: number, end: number, child: (list: number) => number) {
    if (!isAt(row, end, "if")) return;
    const [then, otherwise] = code.nestedIn(row) as Iterable<number>;
    const convert = code.end(then!) - 1;
    if (otherwise === undefined || convert - 1 < code.start(then!)) return;
    if (!code.is(convert - 1, "integer.unbox") || !code.is(convert, "f64.convert_i32_s")) return;
    const use = useOf(row + 1, end);
    if (!use || use.second !== undefined) return;
    const branch: NeutralInstr = { ...(code.part(row) as If), blockType: resultType(use) };
    const nested = [
      code.add([...rowsBetween(code.start(then!), convert), ...use.small()]),
      code.add([...code.rowsOf(child(otherwise)), ...rowsBetween(row + 1, use.last + 1)]),
    ];
    return { last: use.last, entry: { of: atPosition(branch, code.position(row)), nested } satisfies CodeEntry };
  }
  return { useOfLocal, integerUse, branchWithUse, numberReturn };
}

/** Gives a function a shorter way for small integers wherever {@link usesOf} or a code unit allows it. */
function keepsSmallIntegers(
  code: PackedCode,
  source: PackedFunction,
  params: number,
  native: NumericProjection,
): PackedFunction {
  const { fn, choices } = integerLocals(code, source, params);
  const { useOfLocal, integerUse, branchWithUse, numberReturn } = usesOf(code, native, choices);
  const sought = (row: number) => F64_OPERATIONS.has(code.name(row)) || native.isCodeUnitAt(row);
  const rewrite = listRewriter(code, sought, (list, child) => {
    const out: CodeEntry[] = [];
    const end = code.end(list);
    for (let row = code.start(list); row < end; row++) {
      const toInteger = row + 1 < end && code.is(row + 1, "i32.trunc_sat_f64_s");
      if (native.isCodeUnitAt(row) && (toInteger || native.isBox(row + 1, end))) {
        out.push(native.codeUnitAs(toInteger ? "integer" : "box"));
        row++;
        continue;
      }
      const integer = code.is(row, "f64.convert_i32_s") ? integerUse(row + 1, end) : undefined;
      if (integer) {
        out.push(...integer.small());
        row = integer.last;
        continue;
      }
      const read = branchWithUse(row, end, child);
      if (read) {
        out.push(read.entry);
        row = read.last;
        continue;
      }
      const returns = numberReturn(row, end);
      if (returns) {
        out.push(...returns, ...rowsBetween(row, row + 4));
        row += 3;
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
        ...(use.second === undefined ? [] : [...isSmall(get(code.word(use.second, 0))), { op: "i32.and" } as const]),
        {
          of: { op: "if", blockType: resultType(use), then: [], else: [] },
          nested: [code.add([...integerOf(row), ...use.small()]), code.add(general)],
        },
      );
      row = use.last;
    }
    return out;
  });
  return { ...fn, list: rewrite(fn.list) };
}

export function keepSmallIntegers<M extends PhysicalModuleStorage<NeutralInstr>>(
  original: Pick<PackedStorage, "types">,
  closed: Packed<M>,
): Packed<M> {
  const native = numericProjection(original, closed);
  if (!native?.canBox) return closed;
  const functions = closed.functions.map((fn, index) => {
    const type = native.signature(index);
    return type && native.readsNumbers(fn.list) ? keepsSmallIntegers(closed.code, fn, type.params.length, native) : fn;
  });
  return native.finish(functions);
}
