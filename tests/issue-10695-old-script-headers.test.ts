// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10695) What scripts written for browsers and Node.js alike begin with: the header that tells where they run, the
// global object from a function expression, and `var name = name || {}` for a name that the realm holds.
import { it } from "vitest";
import { scriptPrints } from "./helpers/prepared-module-agreement.js";

it("skips the CommonJS branch of a header in a function", () =>
  scriptPrints(
    `(function (root, make) {
       typeof exports === "object" && typeof module !== "undefined" ? module.exports = make() : root.lib = make();
     })(this, function () { return 5; });
     console.log("" + lib);`,
    {},
    "5\n",
  ));

it("takes no script for a module by a call of require", () =>
  scriptPrints(
    `(function (root, make) {
       if (typeof exports === "object" && typeof module === "object") module.exports = make(require("a"));
       else if (typeof exports === "object") exports["lib"] = make(require("a"));
       else root["lib"] = make(root["a"]);
     })(this, function () { return 7; });
     console.log(typeof exports + lib);`,
    {},
    "undefined7\n",
  ));

it("throws for the names of CommonJS that nothing declares", () =>
  scriptPrints(
    `const attempt = (run) => { try { run(); return "none"; } catch (e) { return e.name + ": " + e.message; } };
     console.log(attempt(function () { module.exports = 1; }));
     console.log(attempt(function () { exports.a = 1; }));
     console.log(attempt(function () { Object.defineProperty(exports, "a", { value: 1 }); }));`,
    {},
    "ReferenceError: module is not defined\n" + "ReferenceError: exports is not defined\n".repeat(2),
  ));

it("writes the program's own module and exports", () =>
  scriptPrints(
    `var module = {}, exports = {};
     (function () { module.exports = 4; exports.a = 7; Object.defineProperty(exports, "b", { value: 1 }); })();
     console.log("" + module.exports + exports.a + exports.b);`,
    {},
    "471\n",
  ));

it("finds the global object that a function expression returns or stores", () =>
  scriptPrints(
    `var called = (function () { return Function("return this")(); })();
     var arrow = (() => globalThis)();
     var commonjs = function (run) { var module = { exports: {} }; run(module); return module.exports; };
     var stored = commonjs(function (module) { module.exports = Function("return this")(); });
     var element = commonjs(function (module) { module["exports"] = globalThis; });
     var name = (at) => ["Map", "Set", "Promise"][at];
     console.log(typeof called[name(0)] + typeof arrow[name(1)] + typeof stored[name(2)] + typeof element[name(2)]);`,
    {},
    "function".repeat(4) + "\n",
  ));

it("finds the global object in code that its own initializer makes", () =>
  scriptPrints(
    `var jobs = [];
     var root = (jobs.push(function () { var r = root; console.log(typeof r.Map); }), globalThis);
     jobs[0]();`,
    {},
    "function\n",
  ));

it("keeps the built-in that var finds under its name", () =>
  scriptPrints(
    `var performance = performance || {};
     performance.now = 0;
     function K() {}
     new K();
     console.log("" + performance.now + typeof performance.mark);`,
    {},
    "0undefined\n",
  ));
