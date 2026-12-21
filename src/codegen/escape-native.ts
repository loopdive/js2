// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pure-Wasm legacy `escape` (§B.2.1.1) / `unescape` (§B.2.1.2) for
 * standalone / WASI targets (#3064, follow-up to #3063). In JS-host mode these
 * are `env.escape` / `env.unescape` imports; under `--target
 * standalone`/`--target wasi` there is no JS host, so the call site fell through
 * and returned `null` (~33 `annexB/built-ins/{escape,unescape}` test262 fail).
 * This module emits WasmGC-native implementations following the #679/#682
 * dual-backend pattern (mirrors `uri-encoding-native.ts` — but simpler: `escape`
 * / `unescape` operate on UTF-16 CODE UNITS, so there is no UTF-8 transcoding,
 * no surrogate pairing, and no error case).
 *
 * `escape(string)` (§B.2.1.1) — for each code unit `c`:
 *   - if `c` is in the unescaped set `A-Z a-z 0-9 @ * _ + - . /` → emit `c`;
 *   - else if `c ≥ 256` → emit six code units `%uWXYZ` (WXYZ = four uppercase
 *     hex digits of `c`);
 *   - else (`c < 256`) → emit three code units `%XY` (XY = two uppercase hex
 *     digits of `c`).
 *
 * `unescape(string)` (§B.2.1.2) — scanning index `k` over the input:
 *   - at a `%`:
 *       · if `k ≤ length-6`, unit `k+1` is `u`, and units `k+2..k+5` are all
 *         hex digits → the code unit from those four hex digits; advance 6;
 *       · else if `k ≤ length-3` and units `k+1,k+2` are both hex digits → the
 *         code unit from those two hex digits; advance 3;
 *       · else → the literal `%`; advance 1.
 *   - otherwise the code unit verbatim; advance 1.
 *   Hex digits are matched case-insensitively.
 */
import type { CodegenContext } from "./context/types.js";
import { ensureNativeStringHelpers } from "./native-strings.js";
import { addFuncType } from "./registry/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js"; // (#1916 S3b) stable-regime minting

import { buildEscapeDefinition, buildUnescapeDefinition } from "../runtime/wasmgc/values/legacy-escape-bodies.js";

function emitCodec(ctx: CodegenContext, name: "__escape" | "__unescape"): void {
  if (ctx.funcMap.has(name)) return;
  ensureNativeStringHelpers(ctx);
  const flattenIdx = ctx.nativeStrHelpers.get("__str_flatten")!;
  const typeIdx = addFuncType(ctx, [{ kind: "externref" }], [{ kind: "externref" }]);
  const build = name === "__escape" ? buildEscapeDefinition : buildUnescapeDefinition;
  const definition = build({
    nativeStrTypeIdx: ctx.nativeStrTypeIdx,
    nativeStrDataTypeIdx: ctx.nativeStrDataTypeIdx,
    flatString: [
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: ctx.anyStrTypeIdx },
      { op: "call", funcIdx: flattenIdx },
      { op: "ref.cast", typeIdx: ctx.nativeStrTypeIdx },
    ],
  });
  const idx = mintDefinedFunc(ctx);
  ctx.funcMap.set(name, idx);
  pushDefinedFunc(ctx, idx, { name, typeIdx, ...definition, exported: false });
}

export function emitNativeEscape(ctx: CodegenContext): void {
  emitCodec(ctx, "__escape");
}
export function emitNativeUnescape(ctx: CodegenContext): void {
  emitCodec(ctx, "__unescape");
}
