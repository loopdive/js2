// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8642 — on the Prepared standalone lane Array.from and %TypedArray%.from read a primitive as an array-like: its
// wrapper's `@@iterator`, else ToObject and LengthOfArrayLike (§23.1.2.1 steps 4-9, §23.2.2.1 steps 5-9).
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#8642 — a primitive as the items of a from", () => {
  it.each([
    [
      "a Boolean, a Number and a Symbol without elements",
      `var out = "" + Array.from(true).length + Array.from(5).length + Array.from(Symbol()).length;`,
    ],
    [
      "elements on the wrapper's prototype",
      `Boolean.prototype.length = 2; Boolean.prototype[0] = 1; Boolean.prototype[1] = 2;
       var out = Array.from(true, function (v, i) { return v * 10 + i; }).join();`,
    ],
    [
      "a length getter, whose this is the wrapper object",
      `var seen; Object.defineProperty(Number.prototype, "length", { get: function () { "use strict"; seen = typeof this; return 1; } });
       var out = Array.from(5).length + seen;`,
    ],
    [
      "an iterator on the wrapper's prototype",
      `Number.prototype[Symbol.iterator] = function () { return [1, 2, 3][Symbol.iterator](); };
       var out = Array.from(5).join();`,
    ],
    [
      "a String without its iterator, by its characters",
      `String.prototype[Symbol.iterator] = undefined; var out = Array.from("abc").join() + Uint8Array.from("123").join();`,
    ],
    ["a TypedArray", `var out = Uint8Array.from(5).length + "" + Uint8Array.from(false).length;`],
    [
      "undefined and null, which stay the TypeError",
      `var out = "";
       [undefined, null].forEach(function (v) { try { Array.from(v); } catch (e) { out += e instanceof TypeError; } });`,
    ],
  ])(
    "agrees with node for %s",
    async (_name, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "keeps the abort where only Object.prototype is written and the program holds no wrapper",
    async () => {
      const source = "Object.prototype.length = 1; Object.prototype[0] = 7; var out = Array.from(5)[0];";
      await abortsAtRunTime(source, runnerOptions(), "Array.from needs an unheld primitive wrapper", freshRealmOut);
    },
    SLOW,
  );
});
