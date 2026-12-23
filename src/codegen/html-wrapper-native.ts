// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pure-Wasm Annex B §B.2.2 HTML string-wrapper methods for standalone / WASI
 * (no-JS-host) targets (#3069). `String.prototype.{anchor, big, blink, bold,
 * fixed, fontcolor, fontsize, italics, link, small, strike, sub, sup}` are the
 * legacy `CreateHTML` (§B.2.2.2.1) transforms — each wraps the receiver in an
 * HTML tag, e.g. `"x".bold()` → `"<b>x</b>"`, `"x".anchor(n)` →
 * `'<a name="…">x</a>'`. In JS-host mode these dispatch through
 * `__extern_method_call`; under `--target standalone`/`wasi` there is no JS
 * host, so the call site fell through and returned wrong strings / null-derefed.
 *
 * These are pure UTF-16 string-concatenation transforms — no Unicode substrate.
 * The only non-trivial part is `CreateHTML` step 4.b: when a tag carries an
 * attribute VALUE, each `"` (U+0022) in the value is replaced with `&quot;`.
 * This module emits a single WasmGC-native helper for that quote-escaping
 * (`__str_html_escape_quot`); the tag/attribute concatenation itself is built
 * inline at each call site in `string-ops.ts` via `__str_concat` + string
 * literals. Mirrors the #679/#682 dual-backend pattern (`escape-native.ts`,
 * `case-convert-native.ts`).
 */
import type { Instr, ValType } from "../ir/types.js";
import type { CodegenContext } from "./context/types.js";
import { addFuncType } from "./registry/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js"; // (#1916 S3b) stable-regime minting
import { neutralToGc } from "../wasm/physical/neutral-to-gc.js";
import { buildHtmlQuoteEscape } from "../runtime/wasmgc/values/string-html-escape-body.js";
import { STRING_HTML_METHODS, isStringHtmlMethod } from "../runtime/contracts/native-realm-catalog.js";

/**
 * (#3069) Annex B §B.2.3 legacy HTML string-wrapper method → HTML tag +
 * optional attribute name (ECMA-262 §B.2.3.2..§B.2.3.14), read from the realm
 * catalog's `STRING_HTML_METHODS` (#8588), the one table the Prepared path's
 * CreateHTML reads too. Methods with an `attribute` take one argument (the
 * attribute VALUE, `"`→`&quot;` escaped); the rest take none — which is also
 * their spec `fn.length`. The own-property check is load-bearing: both callers
 * dispatch on arbitrary `String.prototype` member names, and a bare lookup
 * would answer `Object.prototype.toString` for `member === "toString"`.
 *
 * Consumers (#4445): the DIRECT call-site arm in
 * `compileNativeStringMethodCall` (string-ops.ts) and the REFLECTIVE closure
 * body in `string-proto-html.ts`.
 */
export function htmlWrapperFor(method: string): { tag: string; attribute?: string } | undefined {
  return isStringHtmlMethod(method) ? STRING_HTML_METHODS[method] : undefined;
}

/**
 * Ensure `__str_html_escape_quot(s: ref $AnyString) -> ref $NativeString` is
 * emitted (idempotent): `s` flattened, then the CreateHTML step-4.b escaping
 * of `buildHtmlQuoteEscape` (#8588: shared with the Prepared realm).
 *
 * Called from `ensureNativeStringHelpers`, AFTER `__str_flatten` is registered
 * (so a cons-string input can be flattened). `strTypeIdx`/`strDataTypeIdx` are
 * the NativeString struct + its i16 backing-array type indices; `anyStrTypeIdx`
 * is the `$AnyString` supertype.
 */
export function emitNativeHtmlWrapperHelpers(
  ctx: CodegenContext,
  strTypeIdx: number,
  strDataTypeIdx: number,
  anyStrTypeIdx: number,
): void {
  if (ctx.nativeStrHelpers.has("__str_html_escape_quot")) return;

  const strRef: ValType = { kind: "ref", typeIdx: anyStrTypeIdx };
  const flatStrRef: ValType = { kind: "ref", typeIdx: strTypeIdx };
  const flattenIdx = ctx.nativeStrHelpers.get("__str_flatten")!;

  const { locals, escaped } = buildHtmlQuoteEscape({
    nativeStrTypeIdx: strTypeIdx,
    nativeStrDataTypeIdx: strDataTypeIdx,
  });
  const body: Instr[] = [
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: flattenIdx },
    { op: "local.set", index: 1 },
    ...neutralToGc(escaped),
  ];

  const typeIdx = addFuncType(ctx, [strRef], [flatStrRef]);
  const funcIdx = mintDefinedFunc(ctx);
  ctx.nativeStrHelpers.set("__str_html_escape_quot", funcIdx);
  pushDefinedFunc(ctx, funcIdx, {
    name: "__str_html_escape_quot",
    typeIdx,
    locals,
    body,
    exported: false,
  });
}
