// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9097) Single language cases that ES5 files need, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`, ["wasmgc", "linear"]));
};

describe("#9097 String.prototype.localeCompare", () => {
  agree({
    "orders letters, cases, digits and punctuation as the root collation": `
      var words = ["a", "A", "b", "B", "ab", "aB", "Ab", "a b", "a-b", "a_b", "", "1", "10", "2", "\u672a", "\u672aa", "Z", "~"];
      var signs = words.map(function (left) {
        return words.map(function (right) { var n = left.localeCompare(right); return n < 0 ? "-" : n > 0 ? "+" : "0"; }).join("");
      });
      print(signs.join(" "));`,
    "converts its receiver and its argument": `
      var o = { toString: function () { return "a"; }, localeCompare: String.prototype.localeCompare };
      print([o.localeCompare("a"), "a".localeCompare(new String("b")), "undefined".localeCompare(), "a".localeCompare("b", undefined)].join());
      try { String.prototype.localeCompare.call(null, "a"); } catch (e) { print(e instanceof TypeError); }`,
  });
});

describe("#9097 the constructor of a constructor", () => {
  agree({
    "is Function": `print([Object.constructor === Function, Error.constructor === Function, Error("e").constructor === Error].join());`,
  });
});

describe("#9097 + of an object and a function", () => {
  agree({
    "adds their texts": `
      function f() { return 1; }
      print({} + f === "[object Object]" + f.toString());
      print(f + {} === f.toString() + "[object Object]");`,
  });
});

describe("#9097 a comma expression with a boolean on its right", () => {
  agree({
    "is a boolean as an argument": `
      function kind(v) { return typeof v; }
      function test() { var x = "s"; return kind((0, x === "s")); }
      print(test() + kind((1, 5)));`,
  });
});

describe("#9097 new of a bound built-in", () => {
  agree({
    "constructs its target": `
      function construct(f, args) { return new (Function.prototype.bind.apply(f, [null].concat(args)))(); }
      var date = construct(Date, [1957, 4, 27]);
      print([Object.prototype.toString.call(date), date.getFullYear(), date instanceof Date].join());
      var Three = Array.bind(null, 1, 2);
      print(new Three(3).join());
      var error = new (Error.bind(null, "m"))();
      print([error.message, error instanceof Error].join());
      print([new (Map.bind(null))().size, typeof new (Object.bind(null))()].join());`,
    "refuses one that is no constructor": `
      try { new (Symbol.bind(null))(); } catch (e) { print(e.name); }
      try { new (parseInt.bind(null, "5"))(); } catch (e) { print(e.name); }`,
  });
});
