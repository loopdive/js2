// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What an operator answers for constant operands, bit for bit what the emitted code would. */
import type {
  IrBinop,
  IrConst,
  IrInstr,
  IrInstrBinary,
  IrInstrCall,
  IrInstrIntrinsic,
  IrInstrUnary,
  IrType,
  IrUnop,
  IrValueId,
} from "../core/nodes.js";
import { FMOD_EARLY_MAGNITUDE_FN, FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import { MACHINE_BINARY, MACHINE_UNARY, type MachineBinop, type MachineUnop } from "../core/machine-operators.js";
import { calledIntrinsic } from "../core/node-questions.js";
import { foldMachineBinary, foldMachineUnary } from "./fold-machine-operators.js";
import { isWordOperator } from "../core/number-operators.js";

/** An instruction whose answer literal operands may decide. */
export type Foldable = Extract<IrInstr, { readonly kind: "binary" | "unary" | "intrinsic" | "call" | "string.concat" }>;
const FOLDABLE: { readonly [kind in Foldable["kind"]]: true } = {
  binary: true,
  unary: true,
  intrinsic: true,
  call: true,
  "string.concat": true,
};
export const isFoldable = (instr: IrInstr): instr is Foldable => instr.kind in FOLDABLE;

/** What `operator` answers, where its constant operands decide it. */
export function foldOperator(
  operator: IrInstrBinary | IrInstrUnary,
  constantOf: (operand: IrValueId) => IrConst | undefined,
): IrConst | null {
  if (operator.kind === "unary") {
    const operand = constantOf(operator.rand);
    return operand ? foldUnary(operator.op, operand) : null;
  }
  const { op, lhs, rhs, resultType } = operator;
  const [left, right] = [constantOf(lhs), constantOf(rhs)];
  // With NaN, arithmetic and comparisons of f64 answer the same whatever the other operand is.
  const nan = isWordOperator(op) ? undefined : [left, right].find(isNaNConstant);
  const [l, r] = [left ?? nan, right ?? nan];
  return l && r ? foldBinary(op, l, r, resultType) : null;
}

/** Whether a condition holds that is this constant. */
export function truthOf(condition: IrConst | undefined): boolean | undefined {
  switch (condition?.kind) {
    case "bool":
      return condition.value;
    case "i32":
      return condition.value !== 0;
  }
}

export const isNaNConstant = (constant: IrConst | undefined): boolean =>
  constant?.kind === "f64" && Number.isNaN(constant.value);

// ---------------------------------------------------------------------------
// Opcode dispatch tables
// ---------------------------------------------------------------------------

type BinaryFolder = (l: IrConst, r: IrConst, resultType: IrType | null) => IrConst | null;

const BINARY_FOLD_TABLE: Readonly<Record<Exclude<IrBinop, MachineBinop>, BinaryFolder>> = {
  // f64 arithmetic — IEEE-754 semantics match JS number math, so plain
  // JS operators give the right result including NaN / Infinity cases.
  "f64.add": (l, r) => f64Arith(l, r, (a, b) => a + b),
  "f64.sub": (l, r) => f64Arith(l, r, (a, b) => a - b),
  "f64.mul": (l, r) => f64Arith(l, r, (a, b) => a * b),
  "f64.div": (l, r) => f64Arith(l, r, (a, b) => a / b),
  // The constant lattice does not retain the sign of a NaN, so one is left to Wasm.
  "f64.copysign": (l, r) =>
    isNaNConstant(l) || isNaNConstant(r)
      ? null
      : f64Arith(l, r, (a, b) => (b < 0 || Object.is(b, -0) ? -Math.abs(a) : Math.abs(a))),
  // f64 comparison → bool. JS comparison returns the right values for NaN
  // (always false) except for f64.ne, which must be true for NaN != NaN.
  "f64.eq": (l, r) => f64Cmp(l, r, (a, b) => a === b),
  "f64.ne": (l, r) => f64Cmp(l, r, (a, b) => a !== b),
  "f64.lt": (l, r) => f64Cmp(l, r, (a, b) => a < b),
  "f64.le": (l, r) => f64Cmp(l, r, (a, b) => a <= b),
  "f64.gt": (l, r) => f64Cmp(l, r, (a, b) => a > b),
  "f64.ge": (l, r) => f64Cmp(l, r, (a, b) => a >= b),
  // i32 comparison (bool === / !==) → bool.
  "i32.eq": (l, r) => i32Cmp(l, r, (a, b) => a === b),
  "i32.ne": (l, r) => i32Cmp(l, r, (a, b) => a !== b),
  // i32 logical (bool && / bool ||, operands are 0|1).
  "i32.and": (l, r) => i32Bool(l, r, (a, b) => a !== 0 && b !== 0),
  "i32.or": (l, r) => i32Bool(l, r, (a, b) => a !== 0 || b !== 0),
  "i64.eq": (l, r) => i64Cmp(l, r, (a, b) => a === b),
  "i64.lt_u": (l, r) => i64Cmp(l, r, (a, b) => BigInt.asUintN(64, a) < BigInt.asUintN(64, b)),
  "i64.add": (l, r) => i64Arith(l, r, (a, b) => a + b),
  // (#3758) native i32 arithmetic — only ever emitted (see `ir/from-ast.ts`'s
  // `emitI32PureArithmetic`) for operands already proven int32-range under a
  // guard that keeps the true result f64-exact, so folding via plain JS
  // arithmetic + `| 0` wrap is exact here (see `i32Arith`'s doc comment).
  "i32.add": (l, r) => i32Arith(l, r, (a, b) => a + b),
  "i32.sub": (l, r) => i32Arith(l, r, (a, b) => a - b),
  "i32.mul": (l, r) => i32Arith(l, r, Math.imul),
  "i32.div_s": (l, r) => ((toI32(r) ?? 0) >= 1 ? i32Arith(l, r, (a, b) => a / b) : null),
  "i64.rem_s": (l, r) => {
    if (l.kind !== "i64" || r.kind !== "i64" || r.value === 0n) return null;
    if (l.value === -(1n << 63n) && r.value === -1n) return null;
    return { kind: "i64", value: l.value % r.value };
  },
  // #1126 Stage 3 — i32 magnitude compares. Signed ops compare values as
  // signed 32-bit integers; unsigned ops as unsigned. We coerce constants
  // to i32 first then compare in the appropriate domain. JS `>>>0` gives
  // the unsigned 32-bit interpretation of an i32 bit pattern.
  "i32.lt_s": (l, r) => i32CmpSigned(l, r, (a, b) => a < b),
  "i32.le_s": (l, r) => i32CmpSigned(l, r, (a, b) => a <= b),
  "i32.gt_s": (l, r) => i32CmpSigned(l, r, (a, b) => a > b),
  "i32.ge_s": (l, r) => i32CmpSigned(l, r, (a, b) => a >= b),
  "i32.lt_u": (l, r) => i32CmpUnsigned(l, r, (a, b) => a < b),
  "i32.le_u": (l, r) => i32CmpUnsigned(l, r, (a, b) => a <= b),
  "i32.gt_u": (l, r) => i32CmpUnsigned(l, r, (a, b) => a > b),
  "i32.ge_u": (l, r) => i32CmpUnsigned(l, r, (a, b) => a >= b),
  // Slice 11 (#1169n) — JS bitwise ops over f64 operands. ToInt32 each
  // operand (JS coerces) and apply the i32 op; result is the int32 value
  // re-coerced to f64. Uses native JS operators which already implement
  // ToInt32 and ToUint32 — so the constants we produce match what the
  // backend would produce at runtime.
  "js.bitand": (l, r, resultType) => jsBitwise(l, r, resultType, (a, b) => a & b),
  "js.bitor": (l, r, resultType) => jsBitwise(l, r, resultType, (a, b) => a | b),
  "js.bitxor": (l, r, resultType) => jsBitwise(l, r, resultType, (a, b) => a ^ b),
  "js.shl": (l, r, resultType) => jsBitwise(l, r, resultType, (a, b) => a << b),
  "js.shr_s": (l, r, resultType) => jsBitwise(l, r, resultType, (a, b) => a >> b),
  // `>>>` returns a Uint32 in JS — wrap explicitly so TS doesn't widen
  // the lambda return to `number` ambiguously, and so the const f64 we
  // produce is the unsigned interpretation.
  "js.shr_u": (l, r, resultType) => jsBitwise(l, r, resultType, (a, b) => a >>> b),
  "js.imul": (l, r, resultType) => jsBitwise(l, r, resultType, Math.imul),
  // References are never constants.
  "ref.eq": () => null,
  // (#8495) No constant is a pair of numbers.
  "f64x2.add": () => null,
  "f64x2.sub": () => null,
  "f64x2.mul": () => null,
  "f64x2.div": () => null,
};

const remainder = (dividend: number, divisor: number): number => dividend % divisor;

/**
 * The remainder, and the members of `Math` that the specification leaves no choice. The others are approximations: the library's answer can
 * differ in the last bit from that of the engine the compiler runs on.
 */
const EXACT_FUNCTIONS: Readonly<Partial<Record<string, (...operands: number[]) => number | undefined>>> = {
  [FMOD_FN]: remainder,
  [FMOD_EARLY_MAGNITUDE_FN]: remainder,
  "f64.abs": Math.abs,
  "math.abs": Math.abs,
  "f64.ceil": Math.ceil,
  "math.ceil": Math.ceil,
  "math.clz32": Math.clz32,
  "f64.floor": Math.floor,
  "math.floor": Math.floor,
  "math.fround": Math.fround,
  "math.imul": Math.imul,
  "math.max": Math.max,
  "math.min": Math.min,
  "math.pow": (base, exponent) => exactPower(base!, exponent!),
  "math.round": Math.round,
  "math.sign": Math.sign,
  "f64.sqrt": Math.sqrt,
  "math.sqrt": Math.sqrt,
  "f64.trunc": Math.trunc,
  "math.trunc": Math.trunc,
};

/** `base ** exponent` where every step to it is an integer that a double holds exactly: at most 53, but for 0, 1 and -1. */
function exactPower(base: number, exponent: number): number | undefined {
  if (!Number.isInteger(base) || !Number.isInteger(exponent) || exponent < 1 || exponent > 53) return undefined;
  let power = 1;
  for (let step = 0; step < exponent; step++) {
    power *= base;
    if (Math.abs(power) > Number.MAX_SAFE_INTEGER) return undefined;
  }
  return power;
}

/** What a function on numbers of the language itself answers, where its constant operands decide it. */
export function foldNumberFunction(
  instr: IrInstrIntrinsic | IrInstrCall,
  constantOf: (operand: IrValueId) => IrConst | undefined,
): IrConst | null {
  const { args, resultType } = instr;
  const answer = EXACT_FUNCTIONS[(instr.kind === "intrinsic" ? instr.id : calledIntrinsic(instr)) ?? ""];
  if (!answer || resultType?.kind !== "val" || resultType.val.kind !== "f64") return null;
  const operands: number[] = [];
  for (const arg of args) {
    const operand = constantOf(arg);
    if (operand?.kind !== "f64") return null;
    operands.push(operand.value);
  }
  const value = answer(...operands);
  return value === undefined ? null : { kind: "f64", value };
}

function foldBinary(op: IrBinop, l: IrConst, r: IrConst, resultType: IrType | null): IrConst | null {
  if (Object.hasOwn(MACHINE_BINARY, op)) return foldMachineBinary(op as MachineBinop, l, r);
  return BINARY_FOLD_TABLE[op as Exclude<IrBinop, MachineBinop>](l, r, resultType);
}

function foldUnary(op: IrUnop, rand: IrConst): IrConst | null {
  switch (op) {
    case "f64.neg":
      if (rand.kind !== "f64") return null;
      return { kind: "f64", value: -rand.value };
    case "i32.eqz": {
      const v = toI32(rand);
      if (v === null) return null;
      return { kind: "bool", value: v === 0 };
    }
    case "i32.trunc_sat_f64_s": {
      // Slice 12 (#1169o) — saturating f64 → i32. Match Wasm semantics:
      //   NaN → 0, +∞ → INT32_MAX, -∞ → INT32_MIN, otherwise truncate
      //   toward zero with saturation at int32 range.
      if (rand.kind !== "f64") return null;
      const v = rand.value;
      if (Number.isNaN(v)) return { kind: "i32", value: 0 };
      if (v >= 2147483647) return { kind: "i32", value: 2147483647 };
      if (v <= -2147483648) return { kind: "i32", value: -2147483648 };
      return { kind: "i32", value: Math.trunc(v) };
    }
    case "i64.trunc_f64_s":
      if (rand.kind !== "f64" || !Number.isFinite(rand.value) || !Number.isInteger(rand.value)) return null;
      if (rand.value < -(2 ** 63) || rand.value >= 2 ** 63) return null;
      return { kind: "i64", value: BigInt(rand.value) };
    case "f64.convert_i64_s":
      if (rand.kind !== "i64") return null;
      return { kind: "f64", value: Number(rand.value) };
    case "f64.abs":
    case "f64.sqrt":
    case "f64.floor":
    case "f64.ceil":
    case "f64.trunc":
      return rand.kind === "f64" ? { kind: "f64", value: EXACT_FUNCTIONS[op]!(rand.value)! } : null;
    case "f64.convert_i32_s": {
      const v = toI32(rand);
      return v === null ? null : { kind: "f64", value: v | 0 };
    }
    case "i64.extend_i32_s":
    case "i64.extend_i32_u": {
      const v = toI32(rand);
      return v === null ? null : { kind: "i64", value: BigInt(op === "i64.extend_i32_s" ? v | 0 : v >>> 0) };
    }
    case "i32.wrap_i64":
      return rand.kind === "i64" ? { kind: "i32", value: Number(BigInt.asIntN(32, rand.value)) } : null;
    // (#1392) `ref.is_null` is non-foldable — we don't track ref-typed
    // constants in the IrConst lattice, so we can't statically decide
    // whether a Wasm reference is null at compile time. The runtime
    // Wasm `ref.is_null` instruction handles this dynamically.
    case "ref.is_null":
      return null;
    default:
      return Object.hasOwn(MACHINE_UNARY, op) ? foldMachineUnary(op as MachineUnop, rand) : null;
  }
}

// ---------------------------------------------------------------------------
// Const-operand helpers
// ---------------------------------------------------------------------------

function f64Arith(l: IrConst, r: IrConst, fn: (a: number, b: number) => number): IrConst | null {
  if (l.kind !== "f64" || r.kind !== "f64") return null;
  return { kind: "f64", value: fn(l.value, r.value) };
}

function f64Cmp(l: IrConst, r: IrConst, fn: (a: number, b: number) => boolean): IrConst | null {
  if (l.kind !== "f64" || r.kind !== "f64") return null;
  return { kind: "bool", value: fn(l.value, r.value) };
}

function i64Arith(l: IrConst, r: IrConst, fn: (a: bigint, b: bigint) => bigint): IrConst | null {
  if (l.kind !== "i64" || r.kind !== "i64") return null;
  return { kind: "i64", value: BigInt.asIntN(64, fn(l.value, r.value)) };
}

function i64Cmp(l: IrConst, r: IrConst, fn: (a: bigint, b: bigint) => boolean): IrConst | null {
  if (l.kind !== "i64" || r.kind !== "i64") return null;
  return { kind: "bool", value: fn(l.value, r.value) };
}

function i32Cmp(l: IrConst, r: IrConst, fn: (a: number, b: number) => boolean): IrConst | null {
  const la = toI32(l);
  const ra = toI32(r);
  if (la === null || ra === null) return null;
  return { kind: "bool", value: fn(la, ra) };
}

function i32Bool(l: IrConst, r: IrConst, fn: (a: number, b: number) => boolean): IrConst | null {
  const la = toI32(l);
  const ra = toI32(r);
  if (la === null || ra === null) return null;
  return { kind: "bool", value: fn(la, ra) };
}

/**
 * (#3758) Fold native i32 arithmetic — WRAPS modulo 2^32 like real
 * `i32.add`/`i32.sub`/`i32.mul`, via `| 0` (JS bitwise ops coerce through
 * ToInt32, matching Wasm i32 wraparound exactly). This must NOT use
 * `i32.trunc_sat_f64_s`-style saturation — that was the exact bug (#3745's
 * revert) this op exists to avoid; the constant folder has to reproduce the
 * same wrap semantics the runtime instruction has, not saturate.
 */
function i32Arith(l: IrConst, r: IrConst, fn: (a: number, b: number) => number): IrConst | null {
  const la = toI32(l);
  const ra = toI32(r);
  if (la === null || ra === null) return null;
  return { kind: "i32", value: fn(la, ra) | 0 };
}

function toI32(c: IrConst): number | null {
  if (c.kind === "i32") return c.value;
  if (c.kind === "bool") return c.value ? 1 : 0;
  return null;
}

/**
 * #1126 Stage 3 — fold a signed i32 magnitude compare over two i32 / bool
 * constants. JS `<`, `<=`, etc. on signed `number`s match Wasm `i32.lt_s`
 * etc. directly because the values fit in [-2^31, 2^31).
 */
function i32CmpSigned(l: IrConst, r: IrConst, fn: (a: number, b: number) => boolean): IrConst | null {
  const la = toI32(l);
  const ra = toI32(r);
  if (la === null || ra === null) return null;
  // Sign-extend by `| 0` to ensure values are interpreted as signed Int32
  // even if a const slipped through with the bit-pattern of a Uint32.
  return { kind: "bool", value: fn(la | 0, ra | 0) };
}

/**
 * #1126 Stage 3 — fold an unsigned i32 magnitude compare. `>>> 0` reads the
 * bit pattern as a Uint32 (range [0, 2^32)); the comparison then works on
 * the unsigned interpretation.
 */
function i32CmpUnsigned(l: IrConst, r: IrConst, fn: (a: number, b: number) => boolean): IrConst | null {
  const la = toI32(l);
  const ra = toI32(r);
  if (la === null || ra === null) return null;
  return { kind: "bool", value: fn(la >>> 0, ra >>> 0) };
}

/**
 * Slice 11 (#1169n) — fold a `js.bit*` op over two f64 constants. JS
 * coerces each operand to ToInt32/ToUint32, applies the i32 op, and the
 * result is a 32-bit integer that we re-coerce to f64 for IR const land.
 *
 * Native JS `&`, `|`, `^`, `<<`, `>>`, `>>>` implement ToInt32/ToUint32 by
 * spec, so applying the JS operator inside the lambda gives a correct
 * result; we just box it back as `kind: "f64"` so downstream IR sees an
 * f64-typed constant matching the result type the lowerer will emit.
 */
function jsBitwise(
  l: IrConst,
  r: IrConst,
  resultType: IrType | null,
  fn: (a: number, b: number) => number,
): IrConst | null {
  const left = jsNumericConst(l);
  const right = jsNumericConst(r);
  if (left === null || right === null || resultType?.kind !== "val") return null;
  const value = fn(left, right);
  if (resultType.val.kind === "f64") return { kind: "f64", value };
  if (resultType.val.kind === "i32") return { kind: "i32", value: value | 0 };
  return null;
}

function jsNumericConst(value: IrConst): number | null {
  if (value.kind === "f64" || value.kind === "i32") return value.value;
  if (value.kind === "bool") return value.value ? 1 : 0;
  return null;
}
