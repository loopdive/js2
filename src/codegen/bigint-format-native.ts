// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, ValType, WasmFunction } from "../ir/types.js";
import { buildI64ToStringRadixDefinition } from "../runtime/wasmgc/values/bigint-to-string-bodies.js";
import type { CodegenContext } from "./context/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js";
import { ensureNativeStringHelpers } from "./native-strings.js";
import { nativeStringLayoutOf } from "./native-strings-shared.js";
import { addFuncType } from "./registry/types.js";
import { neutralToGc } from "../wasm/physical/neutral-to-gc.js";

function pushFunction(
  ctx: CodegenContext,
  name: string,
  typeIdx: number,
  locals: WasmFunction["locals"],
  body: Instr[],
): number {
  const funcIdx = mintDefinedFunc(ctx);
  ctx.funcMap.set(name, funcIdx);
  pushDefinedFunc(ctx, funcIdx, { name, typeIdx, locals, body, exported: false });
  return funcIdx;
}

/** Emit exact signed-i64 BigInt formatting for radices 2..36. */
export function emitNativeBigIntFormat(ctx: CodegenContext, which: ReadonlySet<string>): void {
  if (!which.has("bigint_toString") && !which.has("bigint_toString_radix")) return;
  ensureNativeStringHelpers(ctx);

  const i32: ValType = { kind: "i32" };
  const i64: ValType = { kind: "i64" };
  const extern: ValType = { kind: "externref" };

  let radixIdx = ctx.funcMap.get("bigint_toString_radix");
  if (radixIdx === undefined) {
    const { locals, body } = buildI64ToStringRadixDefinition(nativeStringLayoutOf(ctx));
    const typeIdx = addFuncType(ctx, [i64, i32], [extern]);
    radixIdx = pushFunction(ctx, "bigint_toString_radix", typeIdx, locals, neutralToGc(body));
  }

  if (which.has("bigint_toString") && !ctx.funcMap.has("bigint_toString")) {
    const typeIdx = addFuncType(ctx, [i64], [extern]);
    pushFunction(
      ctx,
      "bigint_toString",
      typeIdx,
      [],
      [
        { op: "local.get", index: 0 },
        { op: "i32.const", value: 10 },
        { op: "call", funcIdx: radixIdx },
        { op: "return" },
      ],
    );
  }
}
