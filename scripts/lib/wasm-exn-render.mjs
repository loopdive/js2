// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#3613) ONE reader of a thrown Wasm payload, shared by every test262 lane, so that two lanes never name one failure
// differently.

import { irThrownText, thrownKinds, thrownText } from "../../src/shared/contracts/native-output.ts";

/**
 * (#2870) Stringify a thrown payload WITHOUT ever letting a host TypeError
 * escape. A `--target standalone` module's thrown value is frequently a
 * Wasm-GC error struct (an `anyref` with no JS-reachable `toString`); calling
 * `String()` on it makes the HOST `ToPrimitive` throw "Cannot convert object
 * to primitive value". Unguarded, that host throw escaped the extractor and
 * was recorded as the test's failure — masking the REAL signature behind a
 * phantom formatter TypeError and collapsing ~2,014 heterogeneous standalone
 * failures onto one string (#2862).
 *
 * @param {unknown} v
 * @returns {string}
 */
export function safeStringifyThrown(v) {
  try {
    return String(v);
  } catch {
    const t = typeof v;
    return t === "object" || t === "function"
      ? "uncaught Wasm-GC exception (non-stringifiable payload)"
      : `uncaught Wasm exception (${t})`;
  }
}

/**
 * (#2962) The text of a natively thrown Wasm-GC payload, rendered by the module itself: an `$Error_struct` as
 * "TypeError: boom", a Test262Error with its real assertion message. (#9509) A module of the IR path answers through
 * its kind slots. `null` when the module cannot, or the text is empty; the caller then falls back to the #2870 label.
 *
 * @param {any} instance
 * @param {any} payload
 * @returns {string | null}
 */
export const tryNativeExnRender = (instance, payload) =>
  thrownText(instance?.exports, payload) ?? irThrownText(instance?.exports, payload);

/**
 * Pull the thrown payload out of a `WebAssembly.Exception` using the module's
 * own exception tag. Returns `undefined` when there is no instance, no tag, or
 * the lookup throws.
 *
 * @param {any} error
 * @param {any} instance
 * @returns {any}
 */
export function exceptionPayload(error, instance) {
  if (!(error instanceof WebAssembly.Exception) || !instance) return undefined;
  try {
    const tag = instance.exports?.__exn_tag ?? instance.exports?.__tag;
    return tag ? error.getArg(tag, 0) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether only the module may know what `payload` is: a WasmGC reference, or (#9881) an address in linear memory,
 * which JavaScript receives as a bigint.
 */
const moduleReads = (payload) => ["object", "function", "bigint"].includes(typeof payload);

/**
 * A `Name: message` text for a thrown value, used by the npm-compat report, the dogfood lanes and the local
 * runner's compile-crash detail. No runtime-negative verdict reads it: those read `readThrownValue`'s kinds.
 *
 * @param {unknown} error
 * @param {any} [instance]
 * @returns {string}
 */
export function renderHarnessThrownText(error, instance) {
  const payload = exceptionPayload(error, instance);
  if (payload !== undefined) {
    if (payload != null && moduleReads(payload)) {
      const name = payload.name;
      const message = payload.message;
      if (typeof name === "string") return `${name}${message ? `: ${String(message)}` : ""}`;
      const native = tryNativeExnRender(instance, payload);
      if (native != null) return native;
    }
    if (payload !== null) return safeStringifyThrown(payload);
  }
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return safeStringifyThrown(error);
}

/**
 * A trap (`unreachable`, out of bounds, illegal cast, null dereference). A
 * JavaScript throw leaves Wasm as a `WebAssembly.Exception` carried by the
 * exception tag, or as the host's own error object, never as this class.
 *
 * @param {unknown} err
 */
export function isWasmTrap(err) {
  return err instanceof WebAssembly.RuntimeError;
}

/**
 * (#7486) The run-time abort site a trap fired at: the id the site-naming abort left in the module's exported global
 * `__js_value_unsupported_site` (-1 until one fires), as its row of the Prepared site table.
 *
 * @template Row
 * @param {any} instance
 * @param {readonly Row[]} [abortSites]
 * @returns {Row | undefined}
 */
export function abortSiteOf(instance, abortSites = []) {
  const site = instance?.exports.__js_value_unsupported_site?.value;
  return site >= 0 ? abortSites[site] : undefined;
}

/**
 * The Wasm frames of `err`'s stack, innermost first, and, for a trap, the abort it was: (#7486) the run-time abort
 * site it fired at (`abortSiteOf`), or else, where its innermost frame is a Prepared function with an abort body
 * (#7354 U: its body could not be lowered, so the abort is its whole body), that function's row.
 *
 * @param {any} err
 * @param {readonly { name: string }[]} [abortBodies]
 * @param {{ name: string }} [abortSite]
 */
export function wasmErrorSite(err, abortBodies = [], abortSite) {
  const frames = [...String(err?.stack ?? "").matchAll(/at\s+(\S+)\s+\(wasm:\/\//g)].map((m) => m[1]);
  const aborted =
    isWasmTrap(err) && frames.length > 0 ? (abortSite ?? abortBodies.find((row) => row.name === frames[0])) : undefined;
  return { frames, aborted };
}

/**
 * A host error's message, followed for a trap by its Wasm frames in
 * trap-first order (#1316/#1317: the leaf is often a tiny lifted helper whose
 * name alone says nothing without its callers).
 *
 * @param {any} err
 * @param {readonly { name: string, detail: string }[]} [abortBodies]
 * @param {{ name: string, detail: string }} [abortSite]
 * @returns {string}
 */
export function renderHostError(err, abortBodies = [], abortSite) {
  let info = err.message ?? String(err);
  if (!/illegal cast|null|unreachable|out of bounds/.test(info)) return info;
  const { frames, aborted } = wasmErrorSite(err, abortBodies, abortSite);
  if (frames.length === 0) return info;
  if (aborted) info = `aborted in unlowerable unit ${aborted.name}: ${aborted.detail}`;
  info = `${info} [in ${frames[0]}()`;
  // Cap at 3 caller frames so the line stays readable inside the 300-char
  // `error.substring(0, 300)` truncation downstream.
  if (frames.length > 1) info += ` ← ${frames.slice(1, 4).join(" ← ")}`;
  return `${info}]`;
}

/**
 * (#7354 X) The error kinds of a thrown value that was READ: its `name` and its constructor's name (a
 * `class Test262Error extends Error` instance is named "Error"); none for a primitive or a function (a thrown
 * constructor is not an instance of it). A runtime-negative verdict compares these and never the message, so
 * `new Error("expected a TypeError")` is an `Error`.
 *
 * A host-opaque WasmGC payload has neither, nor does an address in linear memory; its kinds are then the ones its module
 * answers (`thrownKinds`, #7453), never its rendered text: a thrown string or an object whose `toString` returns "TypeError: x" has no kind.
 *
 * @param {unknown} value
 * @param {any} [instance]
 * @returns {string[]}
 */
function thrownErrorKinds(value, instance) {
  if (value === null || typeof value === "function" || !moduleReads(value)) return [];
  try {
    const readable = typeof value === "bigint" ? undefined : value;
    const kinds = [readable?.name, readable?.constructor?.name].filter((kind) => typeof kind === "string");
    return kinds.length > 0 ? kinds : thrownKinds(instance?.exports, value);
  } catch {
    // A throwing `name`/`constructor` getter: the kind was not read.
    return [];
  }
}

/** A value the reader could not read: no kind, and a text that says what was not read. */
const unread = (text) => ({ kinds: [], text });

/**
 * Read a `WebAssembly.Exception`'s payload through the instance's own tag: `{ payload }`, or `{ missing }` naming
 * what could not be read.
 */
function tagPayload(error, instance) {
  if (!instance) return { missing: "wasm exception during module init" };
  const tag = instance.exports.__exn_tag ?? instance.exports.__tag;
  if (!tag) return { missing: "unknown thrown value: the module exports no exception tag" };
  try {
    return { payload: error.getArg(tag, 0) };
  } catch {
    return { missing: "unknown thrown value: the module's exception tag does not carry it" };
  }
}

/**
 * (#7354 X) THE reader of a thrown value, for every test262 lane: its error kinds (`thrownErrorKinds`; none when it
 * could not be read) and its text. A runtime-negative verdict reads only the kinds, so a label written for a value
 * that could not be read can never match an expected type.
 *
 * `abortBodies` are the Prepared abort table (#7354 U), `abortSites` its run-time abort sites (#7486).
 *
 * @param {unknown} error
 * @param {{ instance?: any, abortBodies?: readonly any[], abortSites?: readonly any[] }} [context]
 * @returns {{ kinds: string[], text: string }}
 */
export function readThrownValue(error, { instance, abortBodies = [], abortSites = [] } = {}) {
  if (error instanceof WebAssembly.Exception) {
    const { payload, missing } = tagPayload(error, instance);
    if (missing !== undefined) return unread(missing);
    // A null payload is codegen's null guard or TDZ throw, or a user `throw null`, so its kind is not known. Its text
    // stays the label that failing positive rows are bucketed by.
    if (payload == null) return unread("TypeError (null/undefined access)");
    const kinds = thrownErrorKinds(payload, instance);
    if (payload instanceof Error) return { kinds, text: payload.message ?? safeStringifyThrown(payload) };
    // (#2962) A host-opaque GC payload renders through the module's own exports before falling back to the #2870 label.
    return {
      kinds,
      text: (moduleReads(payload) ? tryNativeExnRender(instance, payload) : null) ?? safeStringifyThrown(payload),
    };
  }
  const kinds = thrownErrorKinds(error);
  if (!(error instanceof Error)) return { kinds, text: safeStringifyThrown(error) };
  return { kinds, text: renderHostError(error, abortBodies, abortSiteOf(instance, abortSites)) };
}
