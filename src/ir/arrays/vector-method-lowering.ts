// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8537) The IR of the array methods of a number vector (`vector-methods.ts`), on the lane that proves one
 * (`dynamic/source-number-vectors.ts`). `push` and the searches have lowerings of their own, which every lane shares.
 */
import type { ts } from "../../ts-api.js";
import { type IrNumberArgumentHost, lowerNumber } from "../array-methods/vec-search-join.js";
import { emitRelativeIndex } from "../array-methods/relative-index.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { asVal, irVal, irVec, type IrType, type IrValueId } from "../nodes.js";
import { irVecRangeSymbol } from "../vector-runtime.js";
import { emitUndefinedAwareVecGet } from "./array-element-lowering.js";

const I32: IrType = irVal({ kind: "i32" });
const F64: IrType = irVal({ kind: "f64" });

/** One call: its receiver is lowered, its arguments are not. */
interface MethodCall extends IrNumberArgumentHost {
  readonly vector: IrValueId;
  readonly arguments: readonly ts.Expression[];
  /** Nothing takes the result. */
  readonly discarded: boolean;
}

/** The result, or null for none. */
type MethodLowering = (call: MethodCall) => IrValueId | null;

const i32Const = ({ builder }: MethodCall, value: number): IrValueId => builder.emitConst({ kind: "i32", value }, I32);

const numberArgument = (call: MethodCall, position: number): IrValueId | undefined => {
  const argument = call.arguments[position];
  return argument && lowerNumber(argument, `argument ${position} of an array method`, call);
};

/** The elements `[start, end)` two relative indexes name, both within the vector. The method reads its length last. */
function range(call: MethodCall, start: IrValueId | undefined, end: IrValueId | undefined): [IrValueId, IrValueId] {
  const { builder: b, vector } = call;
  const length = b.emitVecLenI32(vector);
  const within = (index: IrValueId): IrValueId => {
    const position = emitRelativeIndex(b, index, length);
    return b.emitSelect(b.emitBinary("i32.lt_s", position, length, I32), position, length, I32);
  };
  return [start ? within(start) : i32Const(call, 0), end ? within(end) : length];
}

const pop: MethodLowering = (call) => {
  const { builder: b, vector } = call;
  const last = b.emitBinary("i32.sub", b.emitVecLenI32(vector), i32Const(call, 1), I32);
  const element = call.discarded
    ? null
    : emitUndefinedAwareVecGet(vector, last, { proven: false, narrowedI32: false }, call);
  const shorten = b.collectBodyInstrs(() => b.emitVecSetLength(vector, last));
  b.emitIfStmt({ cond: b.emitBinary("i32.ge_s", last, i32Const(call, 0), I32), then: shorten, else: [] });
  return element;
};

const slice: MethodLowering = (call) => {
  const { builder: b, vector } = call;
  const [start, end] = [numberArgument(call, 0), numberArgument(call, 1)];
  const callee = irIntrinsicFuncRef(irVecRangeSymbol("slice", F64));
  return b.emitCall(callee, [vector, ...range(call, start, end)], irVec(F64));
};

const fill: MethodLowering = (call) => {
  const { builder: b, vector } = call;
  const [value, start, end] = [numberArgument(call, 0)!, numberArgument(call, 1), numberArgument(call, 2)];
  b.emitCall(irIntrinsicFuncRef(irVecRangeSymbol("fill", F64)), [vector, value, ...range(call, start, end)], null);
  return vector;
};

const reverse: MethodLowering = ({ builder, vector }) => {
  builder.emitCall(irIntrinsicFuncRef(irVecRangeSymbol("reverse", F64)), [vector], null);
  return vector;
};

const LOWERINGS: ReadonlyMap<string, MethodLowering> = new Map([
  ["pop", pop],
  ["slice", slice],
  ["reverse", reverse],
  ["fill", fill],
]);

/** `vector.method(…)`, or `undefined` if the vector holds no unboxed numbers or the method is lowered elsewhere. */
export function tryLowerVectorMethod(method: string, call: MethodCall): IrValueId | null | undefined {
  const type = call.builder.typeOf(call.vector);
  if (type.kind !== "vec" || asVal(type.elementType)?.kind !== "f64") return undefined;
  return LOWERINGS.get(method)?.(call);
}
