// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

// Keep the two realms separate. Naming both constructors would retain both species getters.
it.each([
  ["Map", "entries"],
  ["Set", "values"],
])(
  "%s has the default iterator as a writable, non-enumerable and configurable own property",
  async (name, method) => {
    await agreesWithNode(
      `
var descriptor = Object.getOwnPropertyDescriptor;
var owns = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
function check(p, key, expected) {
  var d = descriptor(p, key);
  return typeof expected + owns(p, key) + (p[key] === expected) + (d.value === expected)
    + d.writable + d.enumerable + d.configurable;
}
var out = check(${name}.prototype, Symbol.iterator, ${name}.prototype.${method});`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  300_000,
);
