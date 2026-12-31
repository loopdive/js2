// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9698) The loop of a scanner, `while (this.pos < this.input.length) …`, whose `this` is a struct: a tight loop moves
 * the cursor over the characters for which an iteration does nothing but advance it. The facts of the program say what the fields
 * hold and which functions the loop runs, so nothing is left to ask when it runs.
 */
import type { ts } from "../../ts-api.js";
import { advance, declarePlace, i32, I32, isBefore, when, whileLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { SealedSites } from "../classes/sealed-instances.js";
import { irString, type IrType, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";

/** The parts of the loop that the scan stands for. */
export interface ScanCursor {
  /** `this.pos` and `this.input`. */
  readonly position: ts.Expression;
  readonly input: ts.Expression;
  /** What the loop calls: the function of the program or the path of the built-in one that each callee must be. */
  readonly runs: ReadonlyMap<ts.Expression, ts.Node | string>;
}

export interface ScanSets {
  readonly accepted: readonly number[];
  /** The characters at which the loop ends without doing anything. */
  readonly stops: readonly number[];
  /** A code unit at which the loop also ends. */
  readonly terminator?: IrValueId;
  /** The loop also ends at the end of the text, without doing anything. */
  readonly endsAtEnd: boolean;
}

const I64 = irVal({ kind: "i64" });
const F64 = irVal({ kind: "f64" });
const BOOLEAN = irBool();
const ASCII_LIMIT = 128;

/** The number as an int32, and whether it is one that is not negative. */
export function indexOf(b: IrFunctionBuilder, value: IrValueId) {
  const index = b.made(b.emitUnary("i32.trunc_sat_f64_s", value, I32));
  const isIndex = b.made(b.emitBinary("f64.eq", b.emitUnary("f64.convert_i32_u", index, F64), value, BOOLEAN));
  return { index, isIndex };
}

/** Whether `unit`, one of ASCII, is in the set of four words. */
function isIn(b: IrFunctionBuilder, unit: IrValueId, [a = 0, c = 0, d = 0, e = 0]: readonly number[]): IrValueId {
  const pair = (low: number, high: number) =>
    b.emitConst(
      { kind: "i64", value: BigInt.asIntN(64, (BigInt(high) << 32n) | BigInt.asUintN(32, BigInt(low))) },
      I64,
    );
  const isUpper = b.emitBinary("i32.and", unit, i32(b, ASCII_LIMIT / 2), I32);
  const words = b.emitSelect(isUpper, pair(d, e), pair(a, c), I64);
  const bits = b.emitBinary("i64.shr_u", words, b.emitUnary("i64.extend_i32_u", unit, I64), I64);
  return b.emitBinary("i32.and", b.emitUnary("i32.wrap_i64", bits, I32), i32(b, 1), BOOLEAN);
}

/**
 * Moves `place` over `text` and tells in `isDone` whether the loop of the program would end there. The next scan starts
 * from the place alone: the processor need not wait for the character that this one ends at.
 */
function scan(
  b: IrFunctionBuilder,
  text: IrValueId,
  { place, isDone }: { readonly place: number; readonly isDone: number },
  { accepted, stops, terminator, endsAtEnd }: ScanSets,
): void {
  const ofText = (name: string, rest: readonly IrValueId[], result: IrType) => (of: IrValueId) =>
    b.emitCall(irIntrinsicFuncRef(name), [of, ...rest], result)!;
  const isFlat = ofText("js.object.string-is-flat", [], BOOLEAN)(text);
  const flatten = () => ofText("js.object.string-flatten", [], irString)(text);
  const flat = b.made(b.emitIfElseValue(isFlat, () => text, flatten, irString));
  const length = b.made(b.emitUnary("i32.trunc_sat_f64_s", b.emitStringLen(text), I32));
  const loop = b.freshLoopLabel();
  const leaveAs = (done: IrValueId) => {
    b.emitSlotWrite(isDone, done);
    b.emitBrLabel(loop, "break");
  };
  b.emitSlotWrite(isDone, i32(b, endsAtEnd ? 1 : 0));
  const step = () => {
    const unit = b.made(ofText("js.object.flat-string-unit", [b.emitSlotRead(place)], I32)(flat));
    if (terminator !== undefined) when(b, b.emitBinary("i32.eq", unit, terminator, BOOLEAN), () => leaveAs(i32(b, 1)));
    when(b, b.emitBinary("i32.ge_u", unit, i32(b, ASCII_LIMIT), BOOLEAN), () => leaveAs(i32(b, 0)));
    when(
      b,
      isIn(b, unit, accepted),
      () => advance(b, place),
      () => leaveAs(isIn(b, unit, stops)),
    );
  };
  whileLoop(b, () => isBefore(b, place, length), step, loop);
}

/** Moves the cursor of `receiver`; whether the loop is done, and whether it moved. Undefined where a fact is missing. */
export function emitTypedScan(
  b: IrFunctionBuilder,
  sites: SealedSites | undefined,
  receiver: IrValueId,
  { position, input, runs }: ScanCursor,
  sets: ScanSets,
): { readonly isDone: IrValueId; readonly hasMoved: IrValueId } | undefined {
  const cursor = sites?.member(position);
  const text = sites?.member(input);
  if (!sites || !cursor || !text) return undefined;
  if (sites.primitiveOf(position) !== "number" || sites.primitiveOf(input) !== "string") return undefined;
  if (![...runs].every(([callee, target]) => sites.callees.isAlways(callee, target))) return undefined;
  // From any other position, the loop runs as it is: neither done nor moved.
  const { index, isIndex } = indexOf(b, b.made(cursor.read(b, receiver)));
  const place = declarePlace(b, "__scan", index);
  const isDone = declarePlace(b, "__scan_done", i32(b, 0));
  const hasMoved = () => b.emitBinary("i32.ne", b.emitSlotRead(place), index, BOOLEAN);
  when(b, isIndex, () => {
    scan(b, text.read(b, receiver), { place, isDone }, sets);
    when(b, hasMoved(), () =>
      cursor.write(b, receiver, b.emitUnary("f64.convert_i32_s", b.emitSlotRead(place), F64), false),
    );
  });
  return { isDone: b.made(b.emitSlotReadAs(isDone, BOOLEAN)), hasMoved: b.made(hasMoved()) };
}
