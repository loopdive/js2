// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Defines the names that Node gives a program beside those of the language (`lib/internal/bootstrap/`), each made when
 * the program first reads it. `scripts/node/lib/globals.mts` says where the value of each comes from.
 */
module.exports = function defineGlobals(origins, requireBuiltin) {
  const names = Object.entries(origins);
  // It keeps js2's own timers, whose names these replace.
  if (names.length > 0) requireBuiltin.library.internalBinding("timers");
  for (const [name, { module, isWhole, isLateLoaded, isAbsent, isReadOnly, isEnumerable = false }] of names) {
    if (isReadOnly) {
      // internal/bootstrap/web/exposed-window-or-worker.js installs crypto this way.
      requireBuiltin("internal/util").defineReplaceableLazyAttribute(globalThis, module, [name], false, function () {
        if (this !== globalThis && this != null) {
          const { ERR_INVALID_THIS } = requireBuiltin("internal/errors").codes;
          throw new ERR_INVALID_THIS("nullish or must be the global object");
        }
      });
      continue;
    }
    const set = (value) =>
      Object.defineProperty(globalThis, name, { value, writable: true, enumerable: isEnumerable, configurable: true });
    const get = () => {
      if (isAbsent) requireBuiltin.library.missing(`the global ${name}`);
      let value;
      if (isLateLoaded) value = (...args) => requireBuiltin(module)[name](...args);
      else {
        const origin = module === undefined ? globalThis : requireBuiltin(module);
        value = isWhole ? origin : origin[name];
      }
      set(value);
      return value;
    };
    Object.defineProperty(globalThis, name, { get, set, enumerable: isEnumerable, configurable: true });
  }
};
