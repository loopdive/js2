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
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { projectionRewriter } from "./closed-projection.js";
import { switchKey } from "./i32-switch-calls.js";
import { conversionAt, integerLocals, isSmallConstant } from "./integer-locals.js";
import { numericProjection, type NumericProjection } from "./number-projection.js";
import { sameLocal } from "./operand-start.js";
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

const SUMS: Partial<Record<NeutralInstr["op"], NeutralInstr>> = {
  "f64.add": { op: "i32.add" },
  "f64.sub": { op: "i32.sub" },
};

type LocalGet = Extract<NeutralInstr, { op: "local.get" }>;

/** What the f64 of `undefined` is made of. */
const HOLE = new Set<NeutralInstr["op"]>(["i64.const", "f64.reinterpret_i64", "f64.const"]);

const F64_OPERATIONS = [...Object.keys(COMPARISONS), ...Object.keys(SUMS)] as NeutralInstr["op"][];

interface Use {
  readonly end: number;
  /** What a small integer takes instead, which starts with it as an i32. */
  readonly small: () => readonly NeutralInstr[];
  readonly result: "i32" | "anyref";
  /** The local of the second operand, which must hold a small integer, too: it is the i32 after the first. */
  readonly second?: number;
}

const integerOf = (number: NeutralInstr): NeutralInstr[] => [
  number,
  { op: "object.as", type: SMALL_INTEGER },
  { op: "integer.unbox" },
];
const isSmall = (number: NeutralInstr): NeutralInstr[] => [number, { op: "object.is", type: SMALL_INTEGER }];

/** The comparison or boxed sum at `at` whose second f64 is, as an i32, what `operand` loads. */
function operationAt(ops: Ops, at: number, native: NumericProjection, operand: NeutralInstr[]) {
  const name = ops[at]?.op;
  const compare = name && COMPARISONS[name];
  if (compare) return { end: at, small: () => [...operand, compare], result: "i32" } as const;
  const sum = name && SUMS[name];
  if (sum && native.isBox(ops[at + 1]))
    return { end: at + 1, small: () => [...operand, sum, native.boxSignedI32()], result: "anyref" } as const;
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
 * What the code at `start` does with an f64: an index, a bitwise operation, the key of a `switch`, or a comparison or boxed
 * sum with a small integer or a Number.
 */
function useOf(ops: Ops, start: number, native: NumericProjection, choices: ReadonlySet<number>): Use | undefined {
  const integer = integerUse(ops, start);
  if (integer) return integer;
  const operand = smallOperand(ops, start, choices);
  if (operand) return operationAt(ops, operand.end + 1, native, [operand.load]);
  const first = ops[start];
  if (first?.op !== "local.get") return;
  const read = endOfRead(ops, start, first, native);
  const use = read === undefined ? undefined : operationAt(ops, read + 1, native, integerOf(first));
  return use && { ...use, second: first.index };
}

/** Where the f64 of the Number, or (#9115) of `undefined`, in the local that `ops[start]`, `number`, loads is complete. */
function endOfRead(ops: Ops, start: number, number: LocalGet, native: NumericProjection): number | undefined {
  const [test, branch] = [ops[start + 1], ops[start + 2]];
  if (native.isUnbox(test)) return start + 1;
  // A small integer is no other primitive. Only constants can move under the test for one without a look at labels.
  if (test && native.isPrimitiveTest(test) && !native.isNumber(test) && branch?.op === "if" && branch.else) {
    const [same, unbox, zero, quiet, rest] = branch.else;
    const quiets =
      zero === undefined || (zero.op === "f64.const" && Object.is(zero.value, -0) && quiet?.op === "f64.add");
    const constant = branch.then.every(({ op }) => HOLE.has(op));
    if (constant && sameLocal(number, same) && native.isUnbox(unbox) && quiets && !rest) return start + 2;
  }
  return native.conversion(ops, start, number.index)?.end;
}

/** The use of the Number in the local that `start` loads. */
function useOfLocal(ops: Ops, start: number, native: NumericProjection, choices: ReadonlySet<number>): Use | undefined {
  const number = ops[start];
  if (number?.op !== "local.get") return;
  // `local + 1`, `local === 1` and `local + other` of any values come to the f64s only where they are Numbers.
  if (native.isNumber(ops[start + 1])) {
    const second = native.isNumber(ops[start + 3]) && ops[start + 4]?.op === "i32.and" ? ops[start + 2] : undefined;
    const end = second ? start + 5 : start + 2;
    const branch = ops[end];
    if (branch?.op === "if" && sameLocal(number, branch.then[0])) {
      const use = useOfLocal(branch.then, 0, native, choices);
      const guards = !second || (second.op === "local.get" && second.index === use?.second);
      if (guards && use?.end === branch.then.length - 1) return { ...use, end };
    }
  }
  const read = endOfRead(ops, start, number, native);
  if (read === undefined) return;
  const direct = useOf(ops, read + 1, native, choices);
  const [kept, reload] = [ops[read + 1], ops[read + 2]];
  if (direct || kept?.op !== "local.set" || reload?.op !== "local.get" || reload.index !== kept.index) return direct;
  // The f64 waits in a local while the second operand, which may be an object, becomes a Number.
  const use = useOf(ops, read + 3, native, choices);
  return use && { ...use, small: () => [{ op: "f64.convert_i32_s" }, kept, ...integerOf(number), ...use.small()] };
}

const resultType = ({ result }: Use) => ({ kind: "val", type: { kind: result } }) as const;

/**
 * The branch at `start` that reads a small integer as an f64, with the use of the f64 taken into its arms. It tests that
 * one integer, so a use with a second Number is none here.
 */
function useOfRead(ops: Ops, start: number, native: NumericProjection, choices: ReadonlySet<number>) {
  const branch = ops[start];
  if (branch?.op !== "if" || !branch.else) return;
  const [unbox, convert] = branch.then.slice(-2);
  if (unbox?.op !== "integer.unbox" || convert?.op !== "f64.convert_i32_s") return;
  const use = useOf(ops, start + 1, native, choices);
  if (!use || use.second !== undefined) return;
  const then = [...branch.then.slice(0, -1), ...use.small()];
  return { end: use.end, branch: { ...branch, blockType: resultType(use), then, else: branch.else } };
}

/** A shorter way for small integers wherever {@link useOf} or a code unit allows it. */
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
        const use = useOfLocal(ops, i, native, choices);
        if (!use) {
          out.push(rewriteChildren(op, child));
          continue;
        }
        // The matched code itself stays as it is: a second test in it would never find a small integer.
        const general = ops
          .slice(i, use.end + 1)
          .map((part) => (part.op === "if" && part.else ? { ...part, else: child(part.else) } : part));
        out.push(
          ...isSmall(op),
          ...(use.second === undefined
            ? []
            : [...isSmall({ op: "local.get", index: use.second }), { op: "i32.and" } as const]),
          {
            op: "if",
            blockType: resultType(use),
            then: [...integerOf(op), ...use.small()],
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
  // An f64 becomes an index or an i32, meets a constant or another in a sum or comparison, or comes from an integer or a
  // code unit.
  const sought = seek(["i32.trunc_sat_f64_s", "f64.const", "f64.convert_i32_s", ...F64_OPERATIONS], closed, {
    calls: [native.codeUnitAt],
  });
  return native.finish(
    closed.functions.map((fn, index) => {
      const type = native.signature(index);
      return type && native.readsNumbers(fn.body) ? keepsSmallIntegers(fn, type.params.length, native, sought) : fn;
    }),
  );
}
