// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9558) A Number that is a small integer stays one: positions and code units are moved by a constant, read from a text
// and used as an index without becoming an f64 in between. Every other value takes the code that was there before.
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { projectionRewriter } from "./closed-projection.js";
import { sameLocal } from "./operand-start.js";
import { switchKey } from "./i32-switch-calls.js";
import { conversionAt, integerLocals, isSmallConstant } from "./integer-locals.js";
import { numericProjection, type NumericProjection } from "./number-projection.js";
import { seek, type Sought } from "../../../wasm/physical/code-columns.js";

type Ops = readonly NeutralInstr[];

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

/** The integer that the code at `start` loads as an f64, if it is certain to be small. */
function smallOperand(ops: Ops, start: number, choices: ReadonlySet<number>) {
  const [first, convert] = [ops[start], ops[start + 1]];
  if (isSmallConstant(first)) return { end: start, load: n(first.value) };
  if (first?.op === "local.get" && choices.has(first.index) && convert?.op === "f64.convert_i32_s")
    return { end: start + 1, load: first };
  return;
}

/** The use at `start` that takes an f64 for the i32 it is, where it is one. */
function integerUse(ops: Ops, start: number): Use | undefined {
  const conversion = conversionAt(ops, start);
  if (conversion) return { end: start + conversion.length - 1, small: () => [], result: "i32" };
  const key = switchKey(ops, start);
  if (!key) return;
  const { end, number, integer } = key;
  const small = () => [tee(integer), get(integer), { op: "f64.convert_i32_s" } as const, set(number)];
  return { end, small, result: "i32" };
}

/**
 * What the code at `start` does with an f64: an index, a bitwise operation, the key of a `switch`, a comparison with a small
 * integer, or a sum with one as a value.
 */
function useOf(ops: Ops, start: number, native: NumericProjection, choices: ReadonlySet<number>): Use | undefined {
  const integer = integerUse(ops, start);
  if (integer) return integer;
  const operand = smallOperand(ops, start, choices);
  if (!operand) return;
  const { end, load } = operand;
  const op = ops[end + 1];
  const compare = op && COMPARISONS[op.op];
  if (compare) return { end: end + 1, small: () => [load, compare], result: "i32" };
  if ((op?.op !== "f64.add" && op?.op !== "f64.sub") || !native.isBox(ops[end + 2])) return;
  const small = () => [load, { op: op.op === "f64.add" ? "i32.add" : "i32.sub" } as const, native.boxSignedI32()];
  return { end: end + 2, small, result: "anyref" };
}

/** The use of the Number in the local that `start` loads. */
function useOfLocal(ops: Ops, start: number, native: NumericProjection, choices: ReadonlySet<number>): Use | undefined {
  const number = ops[start];
  if (number?.op !== "local.get") return;
  // `local + 1` and `local === 1` of any value come to the f64 only where `local` is a Number.
  const guarded = native.isNumber(ops[start + 1]) ? ops[start + 2] : undefined;
  if (guarded?.op === "if" && sameLocal(number, guarded.then[0])) {
    const use = useOfLocal(guarded.then, 0, native, choices);
    if (use?.end === guarded.then.length - 1) return { ...use, end: start + 2 };
  }
  const read = native.isUnbox(ops[start + 1]) ? start + 1 : native.conversion(ops, start, number.index)?.end;
  return read === undefined ? undefined : useOf(ops, read + 1, native, choices);
}

/** Whether `start` adds two locals of any value, which comes to an f64 only where both are Numbers. */
function isSumOfLocals(ops: Ops, start: number, native: NumericProjection): boolean {
  const [a, testA, b, testB, both, branch] = ops.slice(start, start + 6);
  if (a?.op !== "local.get" || b?.op !== "local.get" || both?.op !== "i32.and" || branch?.op !== "if") return false;
  if (!native.isNumber(testA) || !native.isNumber(testB) || branch.then.length !== 6) return false;
  const [left, unboxLeft, right, unboxRight, add, box] = branch.then;
  const unboxed = native.isUnbox(unboxLeft) && native.isUnbox(unboxRight);
  return sameLocal(a, left) && sameLocal(b, right) && unboxed && add?.op === "f64.add" && native.isBox(box);
}

const resultType = ({ result }: Pick<Use, "result">) => ({ kind: "val", type: { kind: result } }) as const;

const isSmall = (number: NeutralInstr): NeutralInstr[] => [number, { op: "object.is", type: SMALL_INTEGER }];
const unboxSmall = (number: NeutralInstr): NeutralInstr[] => [
  number,
  { op: "object.as", type: SMALL_INTEGER },
  { op: "integer.unbox" },
];

/** The branch at `start` that reads a small integer as an f64, with the use of the f64 taken into its arms. */
function useOfRead(ops: Ops, start: number, native: NumericProjection, choices: ReadonlySet<number>) {
  const branch = ops[start];
  if (branch?.op !== "if" || !branch.else) return;
  const [unbox, convert] = branch.then.slice(-2);
  if (unbox?.op !== "integer.unbox" || convert?.op !== "f64.convert_i32_s") return;
  const use = useOf(ops, start + 1, native, choices);
  if (!use) return;
  const then = [...branch.then.slice(0, -1), ...use.small()];
  return { end: use.end, branch: { ...branch, blockType: resultType(use), then, else: branch.else } };
}

interface Shortcut {
  readonly end: number;
  readonly test: NeutralInstr[];
  readonly then: NeutralInstr[];
  readonly result: Use["result"];
}

/** The shorter way for small integers at `start`. */
function shortcutAt(
  ops: Ops,
  start: number,
  native: NumericProjection,
  choices: ReadonlySet<number>,
): Shortcut | undefined {
  const number = ops[start]!;
  const use = useOfLocal(ops, start, native, choices);
  if (use) return { ...use, test: isSmall(number), then: [...unboxSmall(number), ...use.small()] };
  if (!isSumOfLocals(ops, start, native)) return;
  const other = ops[start + 2]!;
  return {
    end: start + 5,
    test: [...isSmall(number), ...isSmall(other), { op: "i32.and" }],
    then: [...unboxSmall(number), ...unboxSmall(other), { op: "i32.add" }, native.boxSignedI32()],
    result: "anyref",
  };
}

/** A shorter way for small integers wherever {@link shortcutAt} or a code unit allows it. */
function keepsSmallIntegers(
  source: WasmFunction<NeutralInstr>,
  params: number,
  native: NumericProjection,
  sought: Sought,
): WasmFunction<NeutralInstr> {
  const { fn, choices } = integerLocals(source, params);
  const rewrite = projectionRewriter(sought, (ops, child) => {
    const out: NeutralInstr[] = [];
    for (let i = 0; i < ops.length; i++) {
      const [op, next] = [ops[i]!, ops[i + 1]];
      const toInteger = next?.op === "i32.trunc_sat_f64_s";
      const integer = op.op === "f64.convert_i32_s" ? integerUse(ops, i + 1) : undefined;
      const read = useOfRead(ops, i, native, choices);
      if (native.isCodeUnitAt(op) && (toInteger || native.isBox(next))) {
        out.push(native.codeUnitAs(toInteger ? "integer" : "box"));
        i++;
      } else if (integer) {
        out.push(...integer.small());
        i = integer.end;
      } else if (read) {
        const { branch, end } = read;
        out.push({ ...branch, else: [...child(branch.else), ...ops.slice(i + 1, end + 1)] });
        i = end;
      } else {
        const shortcut = shortcutAt(ops, i, native, choices);
        if (!shortcut) {
          out.push(rewriteChildren(op, child));
          continue;
        }
        const { end, test, then } = shortcut;
        // The matched code itself stays as it is: a second test in it would never find a small integer.
        const general = ops
          .slice(i, end + 1)
          .map((part) => (part.op === "if" && part.else ? { ...part, else: child(part.else) } : part));
        out.push(...test, { op: "if", blockType: resultType(shortcut), then, else: general });
        i = end;
      }
    }
    return out;
  });
  return withBody(fn, rewrite(fn.body));
}

export function keepSmallIntegers<M extends PhysicalModuleStorage<NeutralInstr>>(original: M, closed: M): M {
  const native = numericProjection(original, closed);
  if (!native?.canBox) return closed;
  // An f64 becomes an index or an i32, meets a constant, or comes from an integer or a code unit.
  const sought = seek(["i32.trunc_sat_f64_s", "f64.const", "f64.convert_i32_s", "f64.add"], closed, {
    calls: [native.codeUnitAt],
  });
  return native.finish(
    closed.functions.map((fn, index) => {
      const type = native.signature(index);
      return type && native.readsNumbers(fn.body) ? keepsSmallIntegers(fn, type.params.length, native, sought) : fn;
    }),
  );
}
