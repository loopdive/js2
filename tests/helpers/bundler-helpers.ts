// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Esbuild's wrapper, and the copy that an import of such a module gets. */
export const BUNDLER = `
var { defineProperty: define, getOwnPropertyDescriptor: describe, getOwnPropertyNames: names } = Object;
var hasOwn = Object.prototype.hasOwnProperty;
var commonJS = (cb, mod) => function require() {
  return mod || (0, cb[names(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var copy = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of names(from))
      if (!hasOwn.call(to, key) && key !== except)
        define(to, key, { get: () => from[key], enumerable: !(desc = describe(from, key)) || desc.enumerable });
  }
  return to;
};
var toESM = (mod) => copy(define(Object.create(Object.getPrototypeOf(mod)), "default", { value: mod, enumerable: true }), mod);
`;
