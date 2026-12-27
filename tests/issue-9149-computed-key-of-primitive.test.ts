// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9149) A read by a key that no source text spells, off a value that turns out to be a primitive. */
import { it } from "vitest";
import { abortsAtRunTime, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const READ = `const read = (o, k) => o[k]; const print = (...xs) => console.log(xs.map(String).join());`;

it("#9149 a method whose name the source never spells is the run-time abort", async () => {
  const source = `function read(o, k) { return o[k]; } var out = typeof read(5, ["to", "Fixed"].join(""));`;
  await abortsAtRunTime(source, runnerOptions(), undefined, freshRealmOut);
}, 120_000);

it.each([
  ["a key the string lacks", `print(read("abc", "user"), read("abc", "length"), read("abc", "1"));`],
  [
    "a key a number or a boolean lacks",
    `print(read(12, "user"), read({ user: 1 }, "user"), read(true, "user"), read(12, 0));`,
  ],
  [
    "a method of the primitive's prototype",
    `print(read(12, "toFixed").call(12, 2), read("abc", "trim") === String.prototype.trim);`,
  ],
  [
    "a method of Object.prototype",
    `print(typeof read(12, "hasOwnProperty"), typeof read(true, "toString"), typeof read("s", "valueOf"));`,
  ],
  [
    "a member the program adds",
    `Number.prototype.twice = function () { return this * 2; }; print(read(4, "twice").call(4));`,
  ],
  [
    "a well-known symbol, as lodash reads it",
    `const spreadable = Symbol.isConcatSpreadable;
     const isFlat = (v) => Array.isArray(v) || !!(spreadable && v && v[spreadable]);
     print(isFlat("ab"), isFlat(3), isFlat(true), isFlat([1]), isFlat({}));`,
  ],
  [
    "a symbol of the program",
    `const s = Symbol("x"); String.prototype[s] = 7; print(read("ab", s), read(3, s), read({}, s));`,
  ],
  [
    "a property iteratee",
    `const property = (k) => (o) => (o == null ? undefined : o[k]);
     print([1, "q", null, { user: "a" }].map(property("user")));
     print([{ n: 3 }, { n: 2 }].sort((x, y) => property("n")(x) - property("n")(y)).map(property("n")));`,
  ],
])(
  "#9149 %s",
  async (_what, text) => {
    await modulesPrintAsNode({ "entry.mjs": READ + text });
  },
  120_000,
);
