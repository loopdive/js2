// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Constant folding for the middle-end IR — part of Phase 3a (#1167a).
//
// Three classes of rewrites:
//
//   1. `binary(const, const)` / `unary(const)` → `const <computed>`.
//      The instruction keeps its result IrValueId; only the `kind` +
//      operands are replaced with `{ kind: "const", value: <computed> }`.
//      Downstream uses of the result ID keep working with no rename.
//
//   2. `br_if(const cond, A, B)` → `br(A)` or `br(B)`.
//      A constant condition collapses the branch to an unconditional `br`.
//      The dead side becomes unreachable — `deadCode` removes it next.
//
//   3. `if(const cond, A, B)` → the instructions of `A` or of `B`, where the
//      caller asks for it (#8891). The value of the arm takes the place of
//      the result. In the arms of an `if` its condition is as good as a
//      constant (#9139).
//
// The pass walks block.instrs linearly, building up a value-id → IrConst
// map as it goes. Use-def information is NOT persistent — we rebuild the
// const-def map every call (see `lower.ts:293-326` `collectIrUses` /
// `collectTerminatorUses` for the same pattern).
//
// Opcode-specific folding goes through a dispatch table (see
// `BINARY_FOLD_TABLE`) so new Wasm ops can be added without bloating a
// single switch.
//
// `raw.wasm` is opaque — CF never rewrites it and never reads through it.

import {
  forEachInstrDeep,
  directUses,
  type IrBinop,
  type IrBlock,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrInstrStringConcat,
  type IrInstrStringConst,
  type IrInstrUnary,
  type IrTerminator,
  type IrType,
  type IrUnop,
  type IrValueId,
  flatMapArray,
  mapArray,
  mapNestedBuffers,
} from "../nodes.js";
import { MACHINE_BINARY, MACHINE_UNARY, type MachineBinop, type MachineUnop } from "../core/machine-operators.js";
import { foldMachineBinary, foldMachineUnary } from "./fold-machine-operators.js";
import { useCountsOf } from "../analysis/function-uses.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { isBranch } from "../core/node-questions.js";
import { isWordOperator } from "../core/number-operators.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { renameInstrOperands, renameTerminatorOperands } from "./inline-small.js";

/** What becomes of an `if` whose condition is constant. */
export type DecidedBranches = "keep" | "take-arm";

/**
 * Folds instructions of constants and branches on them. Returns the same reference when no changes are made.
 *
 * The ordinary pipeline keeps a decided `if`: its emitter gives a string that an `if` answers the type of the call's
 * parameter, and one without the `if` its own, which `stack-balance.ts` then has to repair.
 */
export function constantFold(
  fn: IrFunction,
  registry?: AllocSiteRegistry,
  decidedBranches: DecidedBranches = "keep",
): IrFunction {
  const constDefs = new Map<IrValueId, IrConst>();
  const stringDefs = new Map<IrValueId, IrInstrStringConst>();
  // The values recorded and not yet left behind, in walk order: a buffer drops its own when the walk leaves it.
  const recorded: IrValueId[] = [];
  const record = (instr: IrInstr): void => {
    if (instr.result === null || constDefs.has(instr.result) || stringDefs.has(instr.result)) return;
    if (instr.kind === "const") constDefs.set(instr.result, instr.value);
    // The text of a message is not the function's own, see `functionStage`.
    else if (instr.kind === "string.const" && !instr.message) stringDefs.set(instr.result, instr);
    else return;
    recorded.push(instr.result);
  };
  // Every top-level constant is seen from the start, in every block: inter-block constant references are valid in
  // Phase 2+ IR.
  for (const block of fn.blocks) for (const instr of block.instrs) record(instr);

  // The result of each `if` that is gone → the value of the arm it takes.
  const taken = new Map<IrValueId, IrValueId>();
  /** The conditions whose arms the walk is in, and which arm it is. */
  const decided = new Map<IrValueId, boolean>();

  let useCounts: ReadonlyMap<IrValueId, number> | undefined;
  /**
   * Whether nothing behind a branch reads what `arm` defines, where the branch itself reads `result`. Code that only
   * `arm` leads to may do that, as long as the other arm leaves (#9053).
   */
  const isClosed = (arm: readonly IrInstr[], result: IrValueId | undefined): boolean => {
    useCounts ??= useCountsOf(fn);
    const defined: IrValueId[] = [];
    const inside = new Map<IrValueId, number>();
    const count = (value: IrValueId): unknown => inside.set(value, (inside.get(value) ?? 0) + 1);
    if (result !== undefined) count(result);
    for (const root of arm)
      forEachInstrDeep(root, (instr) => {
        if (instr.result !== null) defined.push(instr.result);
        directUses(instr).forEach(count);
      });
    return defined.every((value) => (inside.get(value) ?? 0) >= (useCounts!.get(value) ?? 0));
  };

  // Fold one instr, recording the constant it is or becomes, and recursively folding inside its nested buffers (#1925).
  const foldInstr = (instr: IrInstr): IrInstr | readonly IrInstr[] => {
    const folded = tryFoldInstr(instr, constDefs, stringDefs);
    if (folded !== instr && instr.alloc !== undefined && folded.alloc === undefined) retireAllocsIn(instr, registry);
    record(folded);
    if (decidedBranches === "keep" || !isBranch(folded)) return mapNestedBuffers(folded, foldBuffer);
    const branch = decidedBranch(folded, decided.get(folded.cond) ?? truthOf(constDefs.get(folded.cond)));
    if (!branch || !isClosed(branch.dropped, branch.droppedValue)) return foldArms(folded);
    for (const dropped of branch.dropped) retireAllocsIn(dropped, registry);
    const arm = flatMapArray(branch.arm, foldInstr);
    if (branch.value !== undefined) taken.set(folded.result!, taken.get(branch.value) ?? branch.value);
    return arm;
  };

  // Fold a buffer in order. A const defined inside is visible to the later instrs of the buffer and of its nested
  // buffers, but must NOT leak to siblings after it: a `const` inside a loop/if body does not dominate the code that
  // follows. Undoing the buffer's own records costs what it defines, where a copy of the enclosing scope per buffer
  // cost every constant of the function.
  const foldBuffer = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const enclosing = recorded.length;
    const folded = flatMapArray(buffer, foldInstr);
    while (recorded.length > enclosing) {
      const value = recorded.pop()!;
      constDefs.delete(value);
      stringDefs.delete(value);
    }
    return folded;
  };

  const foldArms = (branch: IrInstrIf | IrInstrIfStmt): IrInstr => {
    const outside = decided.get(branch.cond);
    const folded = mapNestedBuffers(branch, (arm) => {
      decided.set(branch.cond, arm === branch.then);
      return foldBuffer(arm);
    });
    if (outside === undefined) decided.delete(branch.cond);
    else decided.set(branch.cond, outside);
    return folded;
  };

  const blocks = mapArray(fn.blocks, (block): IrBlock => {
    const instrs = flatMapArray(block.instrs, foldInstr);
    const terminator = tryFoldTerminator(block.terminator, constDefs);
    return instrs === block.instrs && terminator === block.terminator ? block : { ...block, instrs, terminator };
  });
  if (blocks === fn.blocks) return fn;
  if (taken.size === 0) return { ...fn, blocks };
  const renamed = blocks.map((block) => ({
    ...block,
    instrs: block.instrs.map((instr) => renameInstrOperands(instr, taken)),
    terminator: renameTerminatorOperands(block.terminator, taken),
  }));
  return { ...fn, blocks: renamed };
}

// ---------------------------------------------------------------------------
// Instruction folding
// ---------------------------------------------------------------------------

function tryFoldInstr(
  instr: IrInstr,
  constDefs: ReadonlyMap<IrValueId, IrConst>,
  stringDefs: ReadonlyMap<IrValueId, IrInstrStringConst>,
): IrInstr {
  if (instr.kind === "binary" || instr.kind === "unary") {
    const value = foldOperator(instr, (operand) => constDefs.get(operand));
    return value
      ? { kind: "const", value, result: instr.result, resultType: instr.resultType, site: instr.site }
      : instr;
  }
  if (instr.kind === "string.concat") return tryFoldStringConcat(instr, stringDefs);
  return instr;
}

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

export const isNaNConstant = (constant: IrConst | undefined): boolean =>
  constant?.kind === "f64" && Number.isNaN(constant.value);

function tryFoldStringConcat(
  instr: IrInstrStringConcat,
  stringDefs: ReadonlyMap<IrValueId, IrInstrStringConst>,
): IrInstr {
  const lhs = stringDefs.get(instr.lhs);
  const rhs = stringDefs.get(instr.rhs);
  if (!lhs || !rhs) return instr;
  return {
    kind: "string.const",
    value: lhs.value + rhs.value,
    result: instr.result,
    resultType: instr.resultType,
    ...(instr.site === undefined ? {} : { site: instr.site }),
    // A concat and its value-preserving literal replacement are both string
    // allocations. Keep the stable allocation identity so registry hygiene
    // and later ownership passes observe one continuous site.
    ...(instr.alloc === undefined ? {} : { alloc: instr.alloc }),
  };
}

// ---------------------------------------------------------------------------
// Branch and terminator folding
// ---------------------------------------------------------------------------

const JUMPS: ReadonlySet<IrInstr["kind"]> = new Set(["br.label", "early.return", "throw"]);

/** The arm that `branch` always takes, with its value, unless it jumps away from what follows the branch. */
function decidedBranch(branch: IrInstrIf | IrInstrIfStmt, truthy: boolean | undefined) {
  if (truthy === undefined) return undefined;
  const [arm, dropped] = truthy ? [branch.then, branch.else] : [branch.else, branch.then];
  if (arm.length > 0 && JUMPS.has(arm.at(-1)!.kind)) return undefined;
  if (branch.kind === "if.stmt") return { arm, dropped };
  const [value, droppedValue] = truthy ? [branch.thenValue, branch.elseValue] : [branch.elseValue, branch.thenValue];
  return { arm, dropped, value, droppedValue };
}

function tryFoldTerminator(t: IrTerminator, constDefs: ReadonlyMap<IrValueId, IrConst>): IrTerminator {
  if (t.kind !== "br_if") return t;
  const truthy = truthOf(constDefs.get(t.condition));
  if (truthy === undefined) return t;
  const taken = truthy ? t.ifTrue : t.ifFalse;
  return { kind: "br", branch: taken, site: t.site };
}

/** Whether a condition holds that is this constant. */
function truthOf(condition: IrConst | undefined): boolean | undefined {
  switch (condition?.kind) {
    case "bool":
      return condition.value;
    case "i32":
      return condition.value !== 0;
  }
}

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
  // Preserve the sign bit of NaN as well as ordinary numbers. The constant
  // lattice does not retain NaN payload/sign bits, so leave this to Wasm.
  "f64.copysign": () => null,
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
  // References are never constants.
  "ref.eq": () => null,
  // (#8495) No constant is a pair of numbers.
  "f64x2.add": () => null,
  "f64x2.sub": () => null,
  "f64x2.mul": () => null,
  "f64x2.div": () => null,
};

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
    case "i32.wrap_i64":
      return rand.kind === "i64" ? { kind: "i32", value: Number(BigInt.asIntN(32, rand.value)) } : null;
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
