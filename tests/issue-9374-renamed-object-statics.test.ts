// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9374 — an object made with a function as its prototype, where the program takes the statics out of `Object` by a
// pattern: the import helper that Bun writes for every CommonJS module.
import { it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const HELPER = `
var toESM = (m) => {
  var target = m != null ? create(protoOf(m)) : {};
  for (let key of namesOf(m)) if (!Object.prototype.hasOwnProperty.call(target, key))
    define(target, key, { get: () => m[key], enumerable: true });
  return define(target, "default", { value: m, enumerable: true });
};
function lib(a) { return a + 1; } lib.twice = (a) => 2 * a;
var o = toESM(lib);
print([o.default(1), o.twice(4), o instanceof Function].join());
print("end");`;

it.each([
  [
    "create as a member, the others by a pattern (Bun)",
    `var create = Object.create; var { getPrototypeOf: protoOf, defineProperty: define, getOwnPropertyNames: namesOf } = Object;`,
  ],
  [
    "all by a pattern",
    `var { create, getPrototypeOf: protoOf, "defineProperty": define, getOwnPropertyNames: namesOf } = Object;`,
  ],
])("%s", (_, statics) => printsAsNode(`${statics}${HELPER}`));
