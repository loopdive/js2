// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pure-Wasm legacy `escape` (§B.2.1.1) / `unescape` (§B.2.1.2) for standalone / WASI targets (#3064, follow-up to
 * #3063). In JS-host mode these are `env.escape` / `env.unescape` imports; under `--target standalone` / `--target
 * wasi` there is no JS host, so this module registers WasmGC-native implementations as `__escape` / `__unescape` in
 * `ctx.funcMap`. (#8400) The bodies are the shared runtime's (`src/runtime/wasmgc/values/escape-bodies.ts`), the same
 * the realm binds on the Prepared path; this module only mints them, over legacy's flatten.
 */
import type { ValType } from "../ir/types.js";
import type { CodegenContext } from "./context/types.js";
import { ensureNativeStringHelpers } from "./native-strings.js";
import { addFuncType } from "./registry/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js"; // (#1916 S3b) stable-regime minting
import { gcFragment, neutralToGc } from "../wasm/physical/neutral-to-gc.js";
import { buildEscapeDefinition, buildUnescapeDefinition } from "../runtime/wasmgc/values/escape-bodies.js";
import type { StringScanBindings, StringScanDefinition } from "../runtime/wasmgc/values/string-scan.js";

const EXTERNREF: ValType = { kind: "externref" };

/**
 * Emit the native `__escape(s: externref) -> externref` helper and register it in `ctx.funcMap`. Idempotent. Must run
 * after `ensureNativeStringHelpers` (it calls it) so `__str_flatten` + the NativeString types exist, and before any
 * function body that calls it.
 */
export function emitNativeEscape(ctx: CodegenContext): void {
  emitAnnexBNative(ctx, "__escape", buildEscapeDefinition);
}

/** Emit the native `__unescape(s: externref) -> externref` helper and register it. Idempotent; same prerequisites. */
export function emitNativeUnescape(ctx: CodegenContext): void {
  emitAnnexBNative(ctx, "__unescape", buildUnescapeDefinition);
}

function emitAnnexBNative(
  ctx: CodegenContext,
  name: "__escape" | "__unescape",
  build: (bindings: StringScanBindings) => StringScanDefinition,
): void {
  if (ctx.funcMap.has(name)) return;
  ensureNativeStringHelpers(ctx);
  const flattenIdx = ctx.nativeStrHelpers.get("__str_flatten")!;
  const typeIdx = addFuncType(ctx, [EXTERNREF], [EXTERNREF]);
  const { locals, body } = build({
    nativeStrTypeIdx: ctx.nativeStrTypeIdx,
    nativeStrDataTypeIdx: ctx.nativeStrDataTypeIdx,
    // Legacy's `__str_flatten` takes the `$AnyString` the externref carries and answers the flat `$NativeString`.
    flatString: () =>
      gcFragment([
        { op: "local.get", index: 0 },
        { op: "any.convert_extern" },
        { op: "ref.cast", typeIdx: ctx.anyStrTypeIdx },
        { op: "call", funcIdx: flattenIdx },
      ]),
  });
  const idx = mintDefinedFunc(ctx);
  ctx.funcMap.set(name, idx);
  pushDefinedFunc(ctx, idx, { name, typeIdx, locals, body: neutralToGc(body), exported: false });
}
