// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#6656 slice 4) `BigInt(x)` whose result lands in a REFERENCE slot, exact
 * past 64 bits under the native (standalone) semantic providers. The helper's
 * body is built in runtime/wasmgc/values/bigint-wide-parse-body.ts.
 */
import type { Instr, ValType } from "../ir/types.js";
import { buildBigIntCtorCarrierRescan } from "../runtime/wasmgc/values/bigint-wide-parse-body.js";
import type { CodegenContext, FunctionContext } from "./context/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js";
import { addFuncType } from "./registry/types.js";

/**
 * With the `BigInt(...)` operand (externref) on the stack: when `expectedType`
 * is a reference, emit the exact carrier call and answer true (an externref is
 * then on the stack). False leaves the body untouched.
 */
export function emitBigIntCtorCarrier(ctx: CodegenContext, fctx: FunctionContext, expectedType?: ValType): boolean {
  if (expectedType?.kind !== "externref" && expectedType?.kind !== "anyref") return false;

  const idx = ensureBigIntCtorCarrier(ctx);
  if (idx === undefined) return false;
  fctx.body.push({ op: "call", funcIdx: idx });
  return true;
}

function ensureBigIntCtorCarrier(ctx: CodegenContext): number | undefined {
  const existing = ctx.funcMap.get("__bigint_ctor_carrier");
  if (existing !== undefined) return existing;
  const ctor = ctx.funcMap.get("__bigint_ctor");
  const wide = ctx.nativeBigIntWideTypeIdx;
  const limbs = ctx.nativeBigIntLimbsTypeIdx;
  const flatten = ctx.funcMap.get("__str_flatten") ?? ctx.nativeStrHelpers.get("__str_flatten");
  if (
    ctor === undefined ||
    wide === undefined ||
    limbs === undefined ||
    flatten === undefined ||
    ctx.nativeBigIntTypeIdx < 0 ||
    !ctx.nativeStrings ||
    ctx.anyStrTypeIdx < 0 ||
    ctx.nativeStrTypeIdx < 0 ||
    ctx.nativeStrDataTypeIdx < 0
  ) {
    return undefined;
  }
  const rescan = buildBigIntCtorCarrierRescan(
    {
      str: ctx.nativeStrTypeIdx,
      data: ctx.nativeStrDataTypeIdx,
      limbs,
      wide,
      narrow: ctx.nativeBigIntTypeIdx,
      anyStr: ctx.anyStrTypeIdx,
    },
    flatten,
  );
  // Validation, every error, and the low 64 bits.
  const body: Instr[] = [{ op: "local.get", index: 0 }, { op: "call", funcIdx: ctor }, ...rescan.body];

  const funcIdx = mintDefinedFunc(ctx);
  ctx.funcMap.set("__bigint_ctor_carrier", funcIdx);
  pushDefinedFunc(ctx, funcIdx, {
    name: "__bigint_ctor_carrier",
    typeIdx: addFuncType(ctx, [{ kind: "externref" }], [{ kind: "externref" }]),
    locals: rescan.locals,
    body,
    exported: false,
  });
  return funcIdx;
}
