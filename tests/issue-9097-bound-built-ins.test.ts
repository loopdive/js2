// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9097) `new` of a bound built-in, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`, ["wasmgc", "linear"]));
};

describe("#9097 new of a bound built-in", () => {
  agree({
    "constructs its target": `
      function construct(f, args) { return new (Function.prototype.bind.apply(f, [null].concat(args)))(); }
      var date = construct(Date, [1957, 4, 27]);
      print([Object.prototype.toString.call(date), date.getFullYear(), date instanceof Date].join());
      var Three = Array.bind(null, 1, 2);
      print(new Three(3).join());`,
    "constructs its target, without a list": `
      var error = new (Error.bind(null, "m"))();
      print([error.message, error instanceof Error].join());
      print([new (Map.bind(null))().size, typeof new (Object.bind(null))()].join());`,
    "refuses one that is no constructor": `
      try { new (Symbol.bind(null))(); } catch (e) { print(e.name); }
      try { new (parseInt.bind(null, "5"))(); } catch (e) { print(e.name); }`,
  });
});
