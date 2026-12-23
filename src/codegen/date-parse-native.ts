// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pure-Wasm `Date.parse(str)` / `new Date(str)` for all targets (#2164): the shared native parser
 * (`date-parse-body.ts`, which the Prepared realm's `js.object.date-parse` builds too), registered under
 * `ctx.funcMap` as `__date_parse` with signature `(externref) -> f64` (the time value in milliseconds since the epoch,
 * or NaN on a parse failure).
 */
import type { CodegenContext } from "./context/types.js";
import { ensureNativeStringHelpers } from "./native-strings.js";
import { ensureDateDaysFromCivilHelper } from "./expressions/builtins.js";
import { addFuncType } from "./registry/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js"; // (#1916 S3b) stable-regime minting
import { buildDateParse } from "../runtime/wasmgc/values/date-parse-body.js";
import { neutralToGc } from "../wasm/physical/neutral-to-gc.js";

/** Emit the native `__date_parse` helper (`buildDateParse`) if it is not already present. */
export function emitNativeDateParse(ctx: CodegenContext): void {
  if (ctx.funcMap.has("__date_parse")) return;

  ensureNativeStringHelpers(ctx);
  const flattenIdx = ctx.nativeStrHelpers.get("__str_flatten")!;
  const daysFromCivilIdx = ensureDateDaysFromCivilHelper(ctx);

  const typeIdx = addFuncType(ctx, [{ kind: "externref" }], [{ kind: "f64" }]);
  const funcIdx = mintDefinedFunc(ctx); // (#1916 S3b) stable-regime handle
  ctx.funcMap.set("__date_parse", funcIdx);

  const { locals, body } = buildDateParse(ctx, flattenIdx, daysFromCivilIdx);
  pushDefinedFunc(ctx, funcIdx, { typeIdx, name: "__date_parse", locals, body: neutralToGc(body), exported: false });
}
