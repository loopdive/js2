// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10271) Node binds assert to the original console, but looks up warn on each failure.
const target = console;
const apply = Reflect.apply;
const prepend = Array.prototype.unshift;
const methods = {
  assert(condition: unknown = false, ...args: unknown[]): void {
    if (condition) return;
    if (args.length && typeof args[0] === "string") args[0] = "Assertion failed: " + args[0];
    else apply(prepend, args, ["Assertion failed"]);
    apply(target.warn, target, args);
  },
};

Object.defineProperty(target, "assert", {
  value: methods.assert,
  writable: true,
  configurable: true,
  enumerable: true,
});

export {};
