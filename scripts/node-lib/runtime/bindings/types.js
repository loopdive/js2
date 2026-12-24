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
// These need a check of the internal slot that no method or getter makes without another effect.
absent(binding, [
  "isArgumentsObject",
  "isAsyncFunction",
  "isExternal",
  "isGeneratorFunction",
  "isGeneratorObject",
  "isMapIterator",
  "isModuleNamespaceObject",
  "isPromise",
  "isProxy",
  "isSetIterator",
]);
