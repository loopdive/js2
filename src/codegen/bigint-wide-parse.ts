// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#6656 slice 4) `BigInt(x)` whose result lands in a REFERENCE slot, exact
 * past 64 bits under the native (standalone) semantic providers.
 *
 * `__bigint_ctor` returns the i64 the narrow carrier holds, so a string whose
 * value leaves [-2^63, 2^63-1] wrapped (`BigInt("0b1" + "0".repeat(128))` gave
 * `0n`), and `BigInt(wide)` dropped the high limbs of a `$BigIntWide`. When
 * the call site wants an `externref` anyway, `__bigint_ctor_carrier` answers
 * the exact carrier instead:
 *
 * - it still calls `__bigint_ctor` FIRST, so every TypeError / RangeError /
 *   SyntaxError and every non-string operand keeps its exact existing
 *   behaviour, and the i64 it returns is the wide value's low 64 bits;
 * - a `$BigIntWide` operand is returned as is (BigInt of a BigInt is itself);
 * - a string operand, already validated by that call, is re-scanned exactly
 *   (runtime/wasmgc/values/bigint-wide-parse-body.ts).
 */
import type { Instr, ValType } from "../ir/types.js";
import { boxBigIntInstrs } from "../runtime/wasmgc/values/bigint-primitive-bodies.js";
import {
  buildExactBigIntFromStringBody,
  buildExactBigIntFromStringLocals,
} from "../runtime/wasmgc/values/bigint-wide-parse-body.js";
import { wideTypes } from "./registry/bigint-carrier-types.js";
import type { CodegenContext, FunctionContext } from "./context/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js";
import { nativeStringLayoutOf } from "./native-strings-shared.js";
import { addFuncType } from "./registry/types.js";
import { neutralToGc } from "../wasm/physical/neutral-to-gc.js";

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

// Locals of `__bigint_ctor_carrier` (param 0 is the operand); the exact scan's own slots follow.
const ANY = 1;
const LO = 2;
const FLAT = 3;
const SCAN_BASE = 4;

function ensureBigIntCtorCarrier(ctx: CodegenContext): number | undefined {
  const existing = ctx.funcMap.get("__bigint_ctor_carrier");
  if (existing !== undefined) return existing;
  const ctor = ctx.funcMap.get("__bigint_ctor");
  const carriers = wideTypes(ctx);
  const flatten = ctx.funcMap.get("__str_flatten") ?? ctx.nativeStrHelpers.get("__str_flatten");
  if (
    ctor === undefined ||
    carriers === undefined ||
    flatten === undefined ||
    ctx.anyStrTypeIdx < 0 ||
    ctx.nativeStrTypeIdx < 0 ||
    ctx.nativeStrDataTypeIdx < 0
  ) {
    return undefined;
  }
  const layout = nativeStringLayoutOf(ctx);
  const get = (index: number): Instr => ({ op: "local.get", index });
  const set = (index: number): Instr => ({ op: "local.set", index });
  const body: Instr[] = [
    // Validation, every error, and the low 64 bits.
    get(0),
    { op: "call", funcIdx: ctor },
    set(LO),
    get(0),
    { op: "any.convert_extern" },
    { op: "local.tee", index: ANY },
    { op: "ref.test", typeIdx: carriers.wide },
    { op: "if", blockType: { kind: "empty" }, then: [get(0), { op: "return" }] },
    get(ANY),
    { op: "ref.test", typeIdx: layout.anyStrTypeIdx },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...neutralToGc(boxBigIntInstrs(carriers.narrow, LO)), { op: "return" }],
    },
    get(ANY),
    { op: "ref.cast", typeIdx: layout.anyStrTypeIdx },
    { op: "call", funcIdx: flatten },
    set(FLAT),
    ...neutralToGc(buildExactBigIntFromStringBody(layout, carriers, FLAT, LO, SCAN_BASE)),
  ];

  const funcIdx = mintDefinedFunc(ctx);
  ctx.funcMap.set("__bigint_ctor_carrier", funcIdx);
  pushDefinedFunc(ctx, funcIdx, {
    name: "__bigint_ctor_carrier",
    typeIdx: addFuncType(ctx, [{ kind: "externref" }], [{ kind: "externref" }]),
    locals: [
      { name: "any", type: { kind: "anyref" } },
      { name: "lo", type: { kind: "i64" } },
      { name: "flat", type: { kind: "ref_null", typeIdx: layout.nativeStrTypeIdx } },
      ...buildExactBigIntFromStringLocals(layout, carriers),
    ],
    body,
    exported: false,
  });
  return funcIdx;
}
