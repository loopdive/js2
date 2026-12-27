// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9558) A Number that is a small integer stays one: positions and code units are moved by a constant, read from a text
// and used as an index without becoming an f64 in between. Every other value takes the code that was there before.
import { i32Const as n, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { projectionRewriter } from "./closed-projection.js";
import { numericProjection, type NumericProjection } from "./number-projection.js";
import { seek, type Sought } from "../../../wasm/physical/code-columns.js";

const sameLocal = (a: NeutralInstr, b: NeutralInstr | undefined): boolean =>
  a.op === "local.get" && b?.op === "local.get" && a.index === b.index;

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
  readonly end: number;
  /** What a small integer takes instead, which starts with it as an i32. */
  readonly small: () => readonly NeutralInstr[];
  readonly result: "i32" | "anyref";
}

/** What the code at `start` does with an f64: an index, a comparison with a constant, or a sum with one as a value. */
function useOf(ops: readonly NeutralInstr[], start: number, native: NumericProjection): Use | undefined {
  const [first, op] = [ops[start], ops[start + 1]];
  if (first?.op === "i32.trunc_sat_f64_s") return { end: start, small: () => [], result: "i32" };
  if (first?.op !== "f64.const" || !op || !Number.isInteger(first.value) || Math.abs(first.value) > MAX_CONSTANT)
    return;
  const constant = n(first.value | 0);
  const compare = COMPARISONS[op.op];
  if (compare) return { end: start + 1, small: () => [constant, compare], result: "i32" };
  if ((op.op !== "f64.add" && op.op !== "f64.sub") || !native.isBox(ops[start + 2])) return;
  const small = () => [constant, { op: op.op === "f64.add" ? "i32.add" : "i32.sub" } as const, native.boxSignedI32()];
  return { end: start + 2, small, result: "anyref" };
}

/** The use of the Number in the local that `start` loads. */
function useOfLocal(ops: readonly NeutralInstr[], start: number, native: NumericProjection): Use | undefined {
  const number = ops[start];
  if (number?.op !== "local.get") return;
  // `local + 1` and `local === 1` of any value come to the f64 only where `local` is a Number.
  const guarded = native.isNumber(ops[start + 1]) ? ops[start + 2] : undefined;
  if (guarded?.op === "if" && sameLocal(number, guarded.then[0])) {
    const use = useOfLocal(guarded.then, 0, native);
    if (use?.end === guarded.then.length - 1) return { ...use, end: start + 2 };
  }
  const read = native.isUnbox(ops[start + 1]) ? start + 1 : native.conversion(ops, start, number.index)?.end;
  return read === undefined ? undefined : useOf(ops, read + 1, native);
}

/** A shorter way for small integers wherever {@link useOf} or a code unit allows it. */
function keepsSmallIntegers(
  fn: WasmFunction<NeutralInstr>,
  native: NumericProjection,
  sought: Sought,
): WasmFunction<NeutralInstr> {
  const rewrite = projectionRewriter(sought, (ops, child) => {
    const out: NeutralInstr[] = [];
    for (let i = 0; i < ops.length; i++) {
      const [op, next] = [ops[i]!, ops[i + 1]];
      const toInteger = next?.op === "i32.trunc_sat_f64_s";
      if (native.isCodeUnitAt(op) && (toInteger || native.isBox(next))) {
        out.push(native.codeUnitAs(toInteger ? "integer" : "box"));
        i++;
      } else if (op.op === "f64.convert_i32_s" && toInteger) i++;
      else {
        const use = useOfLocal(ops, i, native);
        if (!use) {
          out.push(rewriteChildren(op, child));
          continue;
        }
        // The matched code itself stays as it is: a second test in it would never find a small integer.
        const general = ops
          .slice(i, use.end + 1)
          .map((part) => (part.op === "if" && part.else ? { ...part, else: child(part.else) } : part));
        out.push(
          op,
          { op: "object.is", type: SMALL_INTEGER },
          {
            op: "if",
            blockType: { kind: "val", type: { kind: use.result } },
            then: [op, { op: "object.as", type: SMALL_INTEGER }, { op: "integer.unbox" }, ...use.small()],
            else: general,
          },
        );
        i = use.end;
      }
    }
    return out;
  });
  return withBody(fn, rewrite(fn.body));
}

export function keepSmallIntegers<M extends PhysicalModuleStorage<NeutralInstr>>(original: M, closed: M): M {
  const native = numericProjection(original, closed);
  if (!native?.canBox) return closed;
  // An f64 becomes an index, meets a constant, or comes from a code unit.
  const sought = seek(["i32.trunc_sat_f64_s", "f64.const"], closed, { calls: [native.codeUnitAt] });
  return native.finish(
    closed.functions.map((fn) => (native.readsNumbers(fn.body) ? keepsSmallIntegers(fn, native, sought) : fn)),
  );
}
