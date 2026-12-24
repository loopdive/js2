// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The checks the language itself can make: a method or getter that throws unless its receiver has the internal slot.
// Read once: a program can replace what it finds on `Reflect`, `Error` and the prototypes.
const { apply } = Reflect;
const { isError } = Error;
const getterOf = (prototype, key) => Reflect.getOwnPropertyDescriptor(prototype, key).get;
const answers = (method) => (value) => {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  try {
    apply(method, value, []);
    return true;
  } catch {
    return false;
  }
};
const binding = module.exports;
binding.isBigIntObject = answers(BigInt.prototype.valueOf);
binding.isBooleanObject = answers(Boolean.prototype.valueOf);
binding.isDate = answers(Date.prototype.getTime);
binding.isMap = answers(getterOf(Map.prototype, "size"));
binding.isNumberObject = answers(Number.prototype.valueOf);
binding.isSet = answers(getterOf(Set.prototype, "size"));
binding.isBoxedPrimitive = (value) =>
  binding.isNumberObject(value) ||
  binding.isStringObject(value) ||
  binding.isBooleanObject(value) ||
  binding.isBigIntObject(value) ||
  binding.isSymbolObject(value);
binding.isArrayBuffer = answers(getterOf(ArrayBuffer.prototype, "byteLength"));
binding.isSharedArrayBuffer =
  typeof SharedArrayBuffer === "undefined" ? () => false : answers(getterOf(SharedArrayBuffer.prototype, "byteLength"));
binding.isAnyArrayBuffer = (value) => binding.isArrayBuffer(value) || binding.isSharedArrayBuffer(value);
binding.isWeakMap = answers(WeakMap.prototype.has);
binding.isWeakSet = answers(WeakSet.prototype.has);
binding.isStringObject = answers(String.prototype.valueOf);
binding.isSymbolObject = answers(Symbol.prototype.valueOf);
const flags = answers(getterOf(RegExp.prototype, "global"));
// `RegExp.prototype` answers too, and is no RegExp.
binding.isRegExp = (value) => flags(value) && value !== RegExp.prototype;
binding.isNativeError = (value) => isError(value);
// The internal slots no method or getter tests without another effect: `__js2wasm_has_slot` is js2's own function.
binding.isArgumentsObject = (value) => __js2wasm_has_slot(value, "arguments");
binding.isGeneratorObject = (value) =>
  __js2wasm_has_slot(value, "generator") || __js2wasm_has_slot(value, "asyncGenerator");
binding.isMapIterator = (value) => __js2wasm_has_slot(value, "mapIterator");
binding.isPromise = (value) => __js2wasm_has_slot(value, "promise");
binding.isProxy = (value) => __js2wasm_has_slot(value, "proxy");
binding.isSetIterator = (value) => __js2wasm_has_slot(value, "setIterator");
// V8 asks the kind of the function; js2 its prototype, which only `Object.setPrototypeOf` tells apart.
const { getPrototypeOf, getOwnPropertyDescriptor, isExtensible } = Reflect;
const kinds = {
  async: getPrototypeOf(async function () {}),
  generator: getPrototypeOf(function* () {}),
  asyncGenerator: getPrototypeOf(async function* () {}),
};
const ofKind = (value, kind) =>
  typeof value === "function" &&
  !binding.isProxy(value) &&
  (getPrototypeOf(value) === kinds[kind] || getPrototypeOf(value) === kinds.asyncGenerator);
binding.isAsyncFunction = (value) => ofKind(value, "async");
binding.isGeneratorFunction = (value) => ofKind(value, "generator");
// A module namespace object by its shape (§10.4.6): no prototype, not extensible, a fixed tag "Module".
binding.isModuleNamespaceObject = (value) => {
  if (value === null || typeof value !== "object" || binding.isProxy(value)) return false;
  if (getPrototypeOf(value) !== null || isExtensible(value)) return false;
  const tag = getOwnPropertyDescriptor(value, Symbol.toStringTag);
  return tag?.value === "Module" && !tag.writable && !tag.enumerable && !tag.configurable;
};
// A pointer of an embedder, of which js2 has none.
binding.isExternal = () => false;
