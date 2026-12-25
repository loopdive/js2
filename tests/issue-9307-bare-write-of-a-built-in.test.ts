// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9307) A program that assigns to the bare name of a built-in global, on the Prepared entry against Node.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => agreesWithNode(`var out = ""; ${source}`, true, runnerOptions(), freshRealmOut), 120_000);
};

describe("#9307 a write of a built-in's bare name", () => {
  agree({
    "replaces the property of the global object until it is written back": `
      var saved = Object;
      try { Object = 12; out += typeof Object; out += this.Object; } finally { Object = saved; }
      out += Object === saved; out += Object.keys({ a: 1 }).join();`,
    "leaves the built-in that literals and other methods use": `
      Array = function () { throw new Error("mine"); };
      out += {}.toString.call(Object.getOwnPropertyNames({})); out += [3, 1].sort().join();
      try { new Array(); } catch (e) { out += e.message; }`,
    "leaves a value that was taken before": `
      function f() { return Map; } var m = f(); Map = 3;
      out += f(); out += new m([[1, 2]]).get(1); out += typeof globalThis.Map;`,
    "is what a conversion written as a call uses, and no other": `
      Number = function (x) { return "mine" + x; };
      out += Number(1); out += +"2"; out += "3" * 2;`,
    "may be compound": `Object = 1; Object += 2; out += Object; Object++; out += Object; out += typeof Array;`,
    "may be that of a loop head or a pattern": `for (Date in { q: 1 }); out += Date; [JSON] = [4]; out += JSON;`,
    "throws in strict code once the property is deleted": `
      (function () {
        "use strict"; Number = 5; out += Number; delete globalThis.Number;
        try { Number = 6; } catch (e) { out += e.name; }
      })();`,
    "throws in strict code where the property goes away between its read and its write": `
      (function () {
        "use strict"; Map = 1; function drop() { delete globalThis.Map; return 5; }
        try { Map += drop(); } catch (e) { out += e.name; } out += typeof Map;
      })();`,
    "does not reach a local binding of the name": `
      function f(Object) { Object = 1; return Object; }
      out += f(2); out += typeof Object; { let Array = 1; Array = 2; out += Array; } out += Array.isArray([]);`,
    "replaces a global function that no code calls": `
      parseInt = 12; parseInt += 1; out += typeof parseInt + parseInt + globalThis.parseInt;`,
    "replaces a global function with one that its callers find": `
      out += parseInt("3"); parseInt = function (x) { return "own" + x; };
      out += parseInt("4") + globalThis.parseInt(5);`,
  });
});
