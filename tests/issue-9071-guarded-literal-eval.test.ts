// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9071) A literal `eval` in a program that may replace the global `eval`, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { scriptPrintsAsNode } from "./helpers/prepared-module-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(source));
};

describe("#9071 the call asks the global eval where it runs", () => {
  agree({
    "before and after the program replaces it": `
      var g = Function("return this")(); print([g.eval === eval, eval("1 + 1")].join());
      g.eval = function (x) { return "mine" + x; };
      print([eval("1")].join());`,
    "through a key the source does not spell": `
      var k = "ev"; var g = this; print([eval("var q = 4; q * 2"), q].join());
      g[k + "al"] = (t) => t + 2;
      print([eval("1"), (0, eval)("1")].join());`,
    "with the caller's locals and this": `
      var o = Function("return this;")(); o["x" + 1] = 5;
      function h(a) { return eval("a + this.z"); }
      print([h.call({ z: 3 }, 4), x1].join()); print("end");`,
    "whose declarations are properties of the global object": `
      var o = Function("return this;")(); o["x" + 1] = 5;
      eval("var made = 7; function mf() { return made; }");
      print([o.made, mf(), delete o.made, typeof made].join()); print("end");`,
    "as a statement of its own in a loop": `
      var g = this; g["ev" + "il"] = 1; var i = 0;
      do { eval("i++") } while (i < 3)
      eval("i += 10")
      print([i, evil].join()); print("end");`,
  });
});

describe("#9071 names of the global object that standalone does not provide", () => {
  agree({
    "are plain globals": `
      global = 5; print([global, this.global].join()); self = 6; window = 7; print([self + window].join());`,
    "are free for a var of an eval": `
      var o = Function("return this;")(); function whole() { return o; } o["x" + 1] = 5;
      eval("var glob = whole(); print([glob === o].join()); { function f() {} }");
      print([typeof f, typeof glob].join());`,
  });
});

it("the rewrite keeps the directive of a strict script", () =>
  scriptPrintsAsNode(
    `"use strict";
    var g = Function("return this")(); g["x" + 1] = 5;
    console.log(eval("var own = 3; own * 2"), typeof own, x1);
    (function () { console.log(this === undefined); })();`,
    {},
  ));
