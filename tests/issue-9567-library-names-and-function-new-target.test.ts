// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9567) Global functions as values beside a realm library, and `Function` as the newTarget of `Reflect.construct`, on
// the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`, ["wasmgc"]), 240_000);
};

describe("#9567 a global function beside the Intl library, whose module declares `isNaN`", () => {
  agree({
    "read by its name and off the global object": `
      var f = isNaN, n = new Intl.NumberFormat("en");
      print([f("x"), f(1), isNaN("y"), Number.isNaN("x"), globalThis.isNaN === f, n.format(1234.5), n.format(NaN)].join());`,
  });
});

it("#9567 a global function beside a module's own binding of its name", () =>
  runPrepared(
    `
    export {};
    var isNaN = function () { return 5; };
    function parseInt() { return 6; }
    var out = [isNaN(1), globalThis.isNaN("x"), parseInt("7"), globalThis.parseInt("7")].join();
    if (out !== "5,true,6,7") throw new Error(out);`,
    { ...runnerOptions(), scriptGoal: false },
  ).then((end) => expect(end).toBe("returned")));

describe("#9567 Reflect.construct with Function as the newTarget", () => {
  agree({
    "spelled there": `
      var o = Reflect.construct(function () { this.a = 1; }, [], Function);
      print([typeof o, o.a, "call" in o, o instanceof Function].join());
      print(Object.getPrototypeOf(o) === Function.prototype);`,
    "under other spellings": `
      function F() { this.a = 1; }
      var made = [
        Reflect["construct"](F, [], Function), (Reflect).construct(F, [], Function),
        Reflect.construct(F, [], globalThis.Function),
      ];
      print(made.map((o) => o.a + " " + (Object.getPrototypeOf(o) === Function.prototype)).join());`,
    "held by a parameter": `
      function isConstructor(f) {
        try { Reflect.construct(function () {}, [], f); } catch (e) { return false; }
        return true;
      }
      print([isConstructor(Function), isConstructor(Map), isConstructor(() => 1)].join());`,
  });
});
