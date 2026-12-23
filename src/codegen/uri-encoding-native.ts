// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pure-Wasm `encodeURI` / `encodeURIComponent` / `decodeURI` / `decodeURIComponent` for standalone / WASI targets
 * (#2500): `__uri_encode(s: externref, mask: i32) -> externref` and `__uri_decode` in `ctx.funcMap`. (#8572) The bodies
 * are the shared runtime's (`src/runtime/wasmgc/values/uri-bodies.ts`), the same the realm binds on the Prepared path;
 * this module only mints them, over legacy's flatten and its URIError.
 */
import type { ValType } from "../ir/types.js";
import type { CodegenContext } from "./context/types.js";
import { ensureNativeStringHelpers, stringConstantExternrefInstrs } from "./native-strings.js";
import { addStringConstantGlobal, ensureExnTag } from "./registry/imports.js";
import { emitWasiErrorConstructor } from "./registry/error-types.js";
import { addFuncType } from "./registry/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js"; // (#1916 S3b) stable-regime minting
import { gcFragment, neutralToGc } from "../wasm/physical/neutral-to-gc.js";
import type { StringScanDefinition } from "../runtime/wasmgc/values/string-scan.js";
import {
  buildUriDecodeDefinition,
  buildUriEncodeDefinition,
  URI_MALFORMED,
  type UriBindings,
} from "../runtime/wasmgc/values/uri-bodies.js";

/** The mask of a call: whether the function keeps the reserved set (`; / ? : @ & = + $ , #`) as it is. */
export const URI_ENCODE_MASK: Record<string, number> = { encodeURIComponent: 0, encodeURI: 1 };
export const URI_DECODE_MASK: Record<string, number> = { decodeURIComponent: 0, decodeURI: 1 };

/** Register `__uri_encode`. Idempotent. Must run before any function body that calls it. */
export function emitNativeUriEncode(ctx: CodegenContext): void {
  emitUriNative(ctx, "__uri_encode", buildUriEncodeDefinition);
}

/** Register `__uri_decode`. Idempotent; same prerequisite. */
export function emitNativeUriDecode(ctx: CodegenContext): void {
  emitUriNative(ctx, "__uri_decode", buildUriDecodeDefinition);
}

function emitUriNative(
  ctx: CodegenContext,
  name: "__uri_encode" | "__uri_decode",
  build: (bindings: UriBindings) => StringScanDefinition,
): void {
  if (ctx.funcMap.has(name)) return;
  ensureNativeStringHelpers(ctx);
  const extern: ValType = { kind: "externref" };
  const flattenIdx = ctx.nativeStrHelpers.get("__str_flatten")!;
  emitWasiErrorConstructor(ctx, "URIError", 1);
  addStringConstantGlobal(ctx, URI_MALFORMED);
  const uriErrorIdx = ctx.funcMap.get("__new_URIError")!;
  const tagIdx = ensureExnTag(ctx);
  const typeIdx = addFuncType(ctx, [extern, { kind: "i32" }], [extern]);
  const { locals, body } = build({
    nativeStrTypeIdx: ctx.nativeStrTypeIdx,
    nativeStrDataTypeIdx: ctx.nativeStrDataTypeIdx,
    params: 2,
    // Legacy's `__str_flatten` takes the `$AnyString` the externref carries and answers the flat `$NativeString`.
    flatString: () =>
      gcFragment([
        { op: "local.get", index: 0 },
        { op: "any.convert_extern" },
        { op: "ref.cast", typeIdx: ctx.anyStrTypeIdx },
        { op: "call", funcIdx: flattenIdx },
      ]),
    keepsReserved: () => [{ op: "local.get", index: 1 }],
    malformed: () =>
      gcFragment([
        ...stringConstantExternrefInstrs(ctx, URI_MALFORMED),
        { op: "call", funcIdx: uriErrorIdx },
        { op: "throw", tagIdx },
      ]),
  });
  const idx = mintDefinedFunc(ctx);
  ctx.funcMap.set(name, idx);
  pushDefinedFunc(ctx, idx, { name, typeIdx, locals, body: neutralToGc(body), exported: false });
}
