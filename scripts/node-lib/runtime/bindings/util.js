// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
module.exports.constants = {
  kPending: 0,
  kFulfilled: 1,
  kRejected: 2,
  kExiting: 0,
  kExitCode: 1,
  kHasExitCode: 2,
  ALL_PROPERTIES: 0,
  ONLY_WRITABLE: 1,
  ONLY_ENUMERABLE: 2,
  ONLY_CONFIGURABLE: 4,
  SKIP_STRINGS: 8,
  SKIP_SYMBOLS: 16,
  kDisallowCloneAndTransfer: 0,
  kTransferable: 1,
  kCloneable: 2,
};
// V8 hides its private symbols from every own-key list; an ordinary symbol is listed.
module.exports.privateSymbols = {
  arrow_message_private_symbol: Symbol("node:arrowMessage"),
  decorated_private_symbol: Symbol("node:decorated"),
  transfer_mode_private_symbol: Symbol("node:transfer_mode"),
  untransferable_object_private_symbol: Symbol("node:untransferableObject"),
};
/** `internalBinding("util").defineLazyProperties`: a member of another module, loaded at its first use. */
module.exports.defineLazyProperties = function defineLazyProperties(target, id, keys, enumerable = true) {
  for (const key of keys) {
    let value;
    let known = false;
    Object.defineProperty(target, key, {
      __proto__: null,
      configurable: true,
      enumerable,
      get() {
        if (!known) {
          value = requireBuiltin(id)[key];
          known = true;
        }
        return value;
      },
      set(replacement) {
        value = replacement;
        known = true;
      },
    });
  }
};
/** The own keys that are no array index. */
module.exports.getOwnNonIndexProperties = function getOwnNonIndexProperties(object, filter) {
  const isIndex = (key) => typeof key === "string" && String(key >>> 0) === key && key !== "4294967295";
  return Reflect.ownKeys(object).filter(
    (key) => !isIndex(key) && (filter === 0 || Reflect.getOwnPropertyDescriptor(object, key)?.enumerable === true),
  );
};
/** `undefined` for no proxy, and a revoked proxy has neither target nor handler. */
module.exports.getProxyDetails = function getProxyDetails(value, showProxy) {
  if (!__js2wasm_has_slot(value, "proxy")) return undefined;
  const handler = __js2wasm_slot(value, "proxyHandler");
  const target = handler === undefined ? null : __js2wasm_slot(value, "proxyTarget");
  return arguments.length === 1 || showProxy === true ? [target, handler ?? null] : target;
};
/** The state, a number of `constants`, and the result of a settled promise. */
module.exports.getPromiseDetails = function getPromiseDetails(value) {
  if (!__js2wasm_has_slot(value, "promise")) return undefined;
  const state = __js2wasm_slot(value, "promiseState");
  return state === module.exports.constants.kPending ? [state] : [state, __js2wasm_slot(value, "promiseResult")];
};
// Known difference: a js2 program does not know the file of a caller, so a deprecated function that only a package calls
// warns too.
module.exports.isInsideNodeModules = () => false;
absent(module.exports, [
  "arrayBufferViewHasBuffer",
  "constructSharedArrayBuffer",
  "getCallSites",
  "getCallerLocation",
  "getConstructorName",
  "getExternalValue",
  "getSharedArrayBufferGrowable",
  "guessHandleType",
  "markPromiseAsHandled",
  "parseEnv",
  "previewEntries",
  "sleep",
]);
absentValues(module.exports, ["shouldAbortOnUncaughtToggle"]);
