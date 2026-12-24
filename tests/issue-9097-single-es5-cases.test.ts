// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9097) Single language cases that ES5 files need, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`, ["wasmgc", "linear"]));
};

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
