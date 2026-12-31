// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9698) The loop of a scanner, `while (this.pos < this.input.length) …`, whose `this` is a struct: one call moves the cursor
 * over the characters for which an iteration does nothing but advance it. The facts of the program say what the fields
 * hold and which functions the loop runs, so nothing is left to ask when it runs.
 */
import type { ts } from "../../ts-api.js";
import { ASCII_SCAN_NO_TERMINATOR } from "../../shared/contracts/ascii-scan.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { SealedSites } from "../classes/sealed-instances.js";
import { irVal, type IrValueId } from "../nodes.js";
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

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });
const BOOLEAN = irBool();

/** The number as an int32 that is not negative, else `other`; and whether it is one. */
export function indexOf(b: IrFunctionBuilder, value: IrValueId, other: number) {
  const int = b.made(b.emitUnary("i32.trunc_sat_f64_s", value, I32));
  const isIndex = b.made(b.emitBinary("f64.eq", b.emitUnary("f64.convert_i32_u", int, F64), value, BOOLEAN));
  return { index: b.emitSelect(isIndex, int, b.emitConst({ kind: "i32", value: other }, I32), I32), isIndex };
}

/** Moves the cursor of `receiver`; whether the loop is done, and whether it moved. Undefined where a fact is missing. */
export function emitTypedScan(
  b: IrFunctionBuilder,
  sites: SealedSites | undefined,
  receiver: IrValueId,
  { position, input, runs }: ScanCursor,
  { accepted, stops, terminator, endsAtEnd }: ScanSets,
): { readonly isDone: IrValueId; readonly hasMoved: IrValueId } | undefined {
  const cursor = sites?.member(position);
  const text = sites?.member(input);
  if (!sites || !cursor || !text) return undefined;
  if (sites.primitiveOf(position) !== "number" || sites.primitiveOf(input) !== "string") return undefined;
  if (![...runs].every(([callee, target]) => sites.callees.isAlways(callee, target))) return undefined;
  const int = (value: number) => b.emitConst({ kind: "i32", value }, I32);
  // From any other position, the loop runs as it is: neither done nor moved.
  const { index, isIndex } = indexOf(b, b.made(cursor.read(b, receiver)), 0);
  const start = b.made(index);
  const scan = () =>
    b.emitCall(
      irIntrinsicFuncRef("js.object.scan-ascii"),
      [
        b.emitCoerceToExternref(text.read(b, receiver)),
        start,
        terminator ?? int(ASCII_SCAN_NO_TERMINATOR),
        int(endsAtEnd ? 1 : 0),
        ...[...accepted, ...stops].map(int),
      ],
      I32,
    )!;
  const result = b.made(b.emitIfElseValue(isIndex, scan, () => start, I32));
  const isDone = b.made(b.emitBinary("i32.lt_s", result, int(0), BOOLEAN));
  const complement = () => b.emitBinary("i32.sub", int(-1), result, I32);
  const end = b.made(b.emitIfElseValue(isDone, complement, () => result, I32));
  const hasMoved = b.made(b.emitBinary("i32.ne", end, start, BOOLEAN));
  const move = b.collectBodyInstrs(() => cursor.write(b, receiver, b.emitUnary("f64.convert_i32_s", end, F64), false));
  b.emitIfStmt({ cond: hasMoved, then: move, else: [] });
  return { isDone, hasMoved };
}
