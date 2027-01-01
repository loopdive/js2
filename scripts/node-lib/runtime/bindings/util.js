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
  module_first_parent_private_symbol: Symbol("node:module_first_parent"),
  contextify_context_private_symbol: Symbol("node:contextify:context"),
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
const CONSTRUCTOR_NAMES = (
  "Map Set WeakMap WeakSet Date RegExp Promise DataView ArrayBuffer SharedArrayBuffer " +
  "MapIterator SetIterator Uint8Array Uint8ClampedArray Uint16Array Uint32Array Int8Array Int16Array Int32Array " +
  "Float16Array Float32Array Float64Array BigInt64Array BigUint64Array"
).split(" ");
const BOXED_NAMES = ["Number", "String", "Boolean", "BigInt", "Symbol"];
/**
 * What made the object, asked only where its prototypes do not tell. Known difference: V8 remembers the class of an
 * object whose prototype was taken away; js2 knows its internal slots, so an instance of a class is an `Object`, and an async function a `Function`.
 */
module.exports.getConstructorName = function getConstructorName(value) {
  const types = requireBuiltin("internal/util/types");
  if (typeof value === "function") return "Function";
  if (Array.isArray(value) && !types.isProxy(value)) return "Array";
  if (types.isNativeError(value)) return "Error";
  if (types.isArgumentsObject(value)) return "Arguments";
  if (types.isGeneratorObject(value)) return "Generator";
  return (
    CONSTRUCTOR_NAMES.find((name) => types[`is${name}`](value)) ??
    BOXED_NAMES.find((name) => types[`is${name}Object`](value)) ??
    "Object"
  );
};
const unavailable = {};
absent(unavailable, ["previewEntries of a WeakMap or WeakSet"]);
// The index in `ITERATION_KINDS` (`iterator-objects.ts`) of the kind of `entries()`.
const KIND_ENTRIES = 2;
/**
 * What a Map or Set iterator still holds, in one list; asked with a second argument also whether that list alternates
 * keys and values. A copy is read, so `value` itself does not move on. Node's own files pass no Map and no Set.
 */
module.exports.previewEntries = function previewEntries(value) {
  const { isWeakMap, isWeakSet } = requireBuiltin("internal/util/types");
  if (isWeakMap(value) || isWeakSet(value)) unavailable["previewEntries of a WeakMap or WeakSet"]();
  const rest = __js2wasm_slot(value, "iteratorCopy");
  if (rest === undefined) return undefined;
  const isKeyValue = __js2wasm_slot(value, "iteratorKind") === KIND_ENTRIES;
  const entries = isKeyValue ? [...rest].flat() : [...rest];
  return arguments.length === 1 ? entries : [entries, isKeyValue];
};
// Known difference: a js2 program does not know the file of a caller, so a deprecated function that only a package calls
// warns too.
module.exports.isInsideNodeModules = () => false;
// Known difference: nor does it know its callers, so that every frame is one without a name and a place.
module.exports.getCallSites = (frameCount) =>
  Array.from({ length: frameCount }, () => ({
    functionName: "",
    scriptId: "0",
    scriptName: "",
    lineNumber: 0,
    columnNumber: 0,
    column: 0,
  }));
/** By a reaction of its own, which nobody hears of. */
module.exports.markPromiseAsHandled = (promise) =>
  void requireBuiltin.library.internalJob(() => Reflect.apply(Promise.prototype.then, promise, [undefined, () => {}]));
/** js2 keeps no places of calls. */
module.exports.getCallerLocation = () => undefined;
module.exports.constructSharedArrayBuffer = (length) => new SharedArrayBuffer(length);
absent(module.exports, [
  "arrayBufferViewHasBuffer",
  "getExternalValue",
  "getSharedArrayBufferGrowable",
  "guessHandleType",
  "parseEnv",
  "sleep",
]);
absentValues(module.exports, ["shouldAbortOnUncaughtToggle"]);
