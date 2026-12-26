// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9254 — on the Prepared path the global object converts to "[object Object]", and a store to a name it inherits from
// Object.prototype (`toString = f`) creates its own property.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

describe("#9254 — the text and the inherited names of the global object", () => {
  it.each([
    [
      "its text, through each conversion",
      `var out = [String(this), "" + globalThis, [this].join(), Object.prototype.toString.call(this)].join();`,
    ],
    [
      "a tag the program gives it, and takes away",
      `var out = String(this); this[Symbol.toStringTag] = "G"; out += this; delete this[Symbol.toStringTag]; out += this;`,
    ],
    [
      "a built-in method bound to it",
      `var split = String.prototype.split.bind(this); this.toString = Object.prototype.toString; var out = split("b").join("|");`,
    ],
    [
      "a store to an inherited name, which leaves Object.prototype alone",
      `var before = typeof toString; toString = 5;
var out = [before, toString, this.toString, Object.hasOwn(this, "toString"), typeof {}.toString, delete this.toString, typeof toString].join();`,
    ],
    [
      "such a store through this, read by name",
      `this.valueOf = 4; function f() { return valueOf; } var out = valueOf + f() + typeof {}.valueOf;`,
    ],
    [
      "stores through globalThis, a pattern, loop heads and strict code",
      `globalThis.toString = 5; toString++; ({ a: valueOf } = { a: 1 }); for (isPrototypeOf in { k: 1 }); for (toLocaleString of [7]);
(function () { "use strict"; propertyIsEnumerable = 8; })();
var out = [toString, valueOf, isPrototypeOf, toLocaleString, propertyIsEnumerable, this.valueOf].join();`,
    ],
    [
      "a with statement, whose object holds the name first",
      `var o = { toString: 1 }; with (o) toString = 2; var out = o.toString + typeof toString; toString = 3; out += toString;`,
    ],
    [
      "a local binding of the name, which hides the global one",
      `toString = 1; function f(toString) { toString = 2; return toString; } var out = f(0) + "," + toString;`,
    ],
  ])("%s", (_name, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);
});
